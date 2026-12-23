import crypto from 'node:crypto';
import express from 'express';
import { invalid, parseAsado, parseAsadoHeader, parseId, parsePerson } from './validate.js';

const COOKIE = 'asado_session';
const SESSION_DAYS = 180;
const WINDOW_MS = 15 * 60 * 1000;
const MAX_PER_IP = 10;       // failed sign-ins per address and window
const MAX_TOTAL = 100;       // failed sign-ins overall and window (spoofed addresses)

const CSP = [
  "default-src 'none'", "script-src 'self'", "style-src 'self'", "font-src 'self'",
  "img-src 'self' data:", "connect-src 'self'", "base-uri 'none'", "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest();
// Hash first so both sides have equal length, then compare in constant time.
const same = (a, b) => crypto.timingSafeEqual(sha(a), sha(b));

// Refuse to start with missing, placeholder or guessable secrets.
export function checkSecrets({ token, password }) {
  if (!token || token.length < 16 || /CHANGE_ME/i.test(token)) {
    throw new Error('API_TOKEN must be a random value of at least 16 characters (openssl rand -hex 32)');
  }
  if (password && (password.length < 10 || /CHANGE_ME/i.test(password))) {
    throw new Error('APP_PASSWORD must be at least 10 characters');
  }
}

export function createApp({ pool, token, password, webDir, now = Date.now }) {
  checkSecrets({ token, password });
  const loginSecret = password || token;
  // Changing either secret signs every device out.
  const sessionKey = sha(`asado-session|${token}|${loginSecret}`);
  const sign = (exp) => crypto.createHmac('sha256', sessionKey).update(String(exp)).digest('base64url');

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 'loopback');   // `tailscale serve` proxies from 127.0.0.1
  app.set('query parser', false);

  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy': CSP,
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    });
    if (req.secure) res.set('Strict-Transport-Security', 'max-age=31536000');
    if (req.path.startsWith('/api')) res.set('Cache-Control', 'no-store');
    next();
  });

  app.get('/api/health', (req, res) => res.json({ ok: true }));

  // The app and API share one address, so nothing legitimate is cross-site.
  app.use('/api', (req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD') return next();
    const site = req.get('sec-fetch-site');
    const origin = req.get('origin');
    let ok = true;
    if (site) ok = site === 'same-origin' || site === 'none';
    else if (origin) {
      try { ok = new URL(origin).host === req.get('host'); } catch { ok = false; }
    }
    return ok ? next() : res.status(403).json({ error: 'cross_site' });
  });

  app.use('/api', express.json({ limit: '512kb' }));

  // ---- Sign-in ----
  const failures = new Map();   // ip -> { count, until }; '*' is the overall counter
  const blocked = (key, max) => {
    const f = failures.get(key);
    if (f && f.until <= now()) { failures.delete(key); return false; }
    return !!f && f.count >= max;
  };
  const fail = (key) => {
    const f = failures.get(key);
    if (f && f.until > now()) f.count++;
    else failures.set(key, { count: 1, until: now() + WINDOW_MS });
  };

  const readCookie = (req) => {
    for (const part of (req.get('cookie') || '').split(';')) {
      const i = part.indexOf('=');
      if (i > 0 && part.slice(0, i).trim() === COOKIE) return part.slice(i + 1).trim();
    }
    return '';
  };
  const signedIn = (req) => {
    const [exp, mac] = readCookie(req).split('.');
    if (exp && mac && /^\d+$/.test(exp) && Number(exp) > now() && same(mac, sign(exp))) return true;
    const auth = req.get('authorization') || '';   // scripts and curl
    return auth.startsWith('Bearer ') && same(auth.slice(7), token);
  };
  const cookieOptions = (req) => ({ httpOnly: true, sameSite: 'strict', secure: req.secure, path: '/' });

  app.get('/api/session', (req, res) => res.json({ app: 'asado', signedIn: signedIn(req) }));

  app.post('/api/login', (req, res) => {
    if (blocked(req.ip, MAX_PER_IP) || blocked('*', MAX_TOTAL)) {
      return res.status(429).json({ error: 'too_many_attempts' });
    }
    const given = req.body && req.body.password;
    if (typeof given !== 'string' || !same(given, loginSecret)) {
      if (failures.size > 5000) failures.clear();
      fail(req.ip); fail('*');
      return res.status(401).json({ error: 'wrong_password' });
    }
    failures.delete(req.ip);
    const maxAge = SESSION_DAYS * 24 * 3600 * 1000;
    const exp = now() + maxAge;
    res.cookie(COOKIE, `${exp}.${sign(exp)}`, { ...cookieOptions(req), maxAge });
    res.json({ ok: true });
  });

  app.post('/api/logout', (req, res) => {
    res.clearCookie(COOKIE, cookieOptions(req));
    res.json({ ok: true });
  });

  app.use('/api', (req, res, next) =>
    (signedIn(req) ? next() : res.status(401).json({ error: 'unauthorized' })));

  // Rejections go to the error handler below instead of crashing the process.
  const wrap = (fn) => (req, res, next) => Promise.resolve().then(() => fn(req, res)).catch(next);

  // ---- People (persistent roster) ----
  app.get('/api/people', wrap(async (req, res) => {
    const { rows } = await pool.query('select id, name, last_name, come_carne from people order by name, last_name');
    res.json(rows);
  }));

  app.post('/api/people', wrap(async (req, res) => {
    const id = parseId(req.body && req.body.id, 'id');
    const p = parsePerson(req.body);
    await pool.query(
      `insert into people (id, name, last_name, come_carne) values ($1, $2, $3, $4)
       on conflict (id) do update set name = excluded.name, last_name = excluded.last_name, come_carne = excluded.come_carne`,
      [id, p.name, p.last_name, p.come_carne]
    );
    res.json({ ok: true, id });
  }));

  app.put('/api/people/:id', wrap(async (req, res) => {
    const id = parseId(req.params.id, 'id');
    const p = parsePerson(req.body);
    const { rows } = await pool.query(
      'update people set name = $2, last_name = $3, come_carne = $4 where id = $1 returning id',
      [id, p.name, p.last_name, p.come_carne]
    );
    if (!rows.length) return res.status(404).json({ error: 'not_found' });
    res.json({ ok: true });
  }));

  app.delete('/api/people/:id', wrap(async (req, res) => {
    await pool.query('delete from people where id = $1', [parseId(req.params.id, 'id')]);
    res.json({ ok: true });
  }));

  // ---- Asados ----
  async function readAsado(db, id) {
    const a = await db.query(
      'select id, name, event_date::text as event_date, grams, version from asados where id = $1', [id]);
    if (!a.rows.length) return null;
    const expenses = await db.query(
      `select id, description, price::float8 as price, es_carne, paid_by
       from expenses where asado_id = $1 order by position`, [id]);
    const participants = await db.query(
      `select id, person_id, name, come_carne, pagado, paid_amount::float8 as paid_amount, is_host
       from asado_participants where asado_id = $1 order by position`, [id]);
    return { ...a.rows[0], expenses: expenses.rows, participants: participants.rows };
  }

  app.get('/api/asados', wrap(async (req, res) => {
    const { rows } = await pool.query(
      `select a.id, a.name, a.event_date::text as event_date, a.updated_at from asados a
       order by coalesce(a.event_date, a.created_at::date) desc, a.created_at desc`
    );
    res.json(rows);
  }));

  app.post('/api/asados', wrap(async (req, res) => {
    const id = parseId(req.body && req.body.id, 'id');
    const a = parseAsadoHeader(req.body);
    await pool.query('insert into asados (id, name, event_date, grams) values ($1, $2, $3, $4)',
      [id, a.name, a.event_date, a.grams]);
    res.json({ ok: true, id, version: 0 });
  }));

  app.get('/api/asados/:id', wrap(async (req, res) => {
    const a = await readAsado(pool, parseId(req.params.id, 'id'));
    return a ? res.json(a) : res.status(404).json({ error: 'not_found' });
  }));

  // Full replace of an asado's contents, all-or-nothing. `version` is the one the
  // client started from: if another device saved since, nothing is written and the
  // current contents come back with a 409 so the client can merge and retry.
  app.put('/api/asados/:id', wrap(async (req, res) => {
    const id = parseId(req.params.id, 'id');
    const a = parseAsado(req.body);
    const client = await pool.connect();
    try {
      await client.query('begin');
      const saved = await client.query(
        `update asados set name = $3, event_date = $4, grams = $5, version = version + 1, updated_at = now()
         where id = $1 and version = $2 returning version`,
        [id, a.version, a.name, a.event_date, a.grams]
      );
      if (!saved.rows.length) {
        const current = await readAsado(client, id);
        await client.query('rollback');
        return current
          ? res.status(409).json({ error: 'conflict', asado: current })
          : res.status(404).json({ error: 'not_found' });
      }

      await client.query('delete from expenses where asado_id = $1', [id]);
      for (const [i, e] of a.expenses.entries()) {
        await client.query(
          `insert into expenses (id, asado_id, description, price, es_carne, paid_by, position)
           values ($1, $2, $3, $4, $5, $6, $7)`,
          [e.id, id, e.description, e.price, e.es_carne, e.paid_by, i]
        );
      }

      await client.query('delete from asado_participants where asado_id = $1', [id]);
      for (const [i, p] of a.participants.entries()) {
        // The subselect drops links to roster people that were deleted meanwhile.
        await client.query(
          `insert into asado_participants
             (id, asado_id, person_id, name, come_carne, pagado, paid_amount, is_host, position)
           values ($1, $2, (select id from people where id = $3), $4, $5, $6, $7, $8, $9)`,
          [p.id, id, p.person_id, p.name, p.come_carne, p.pagado, p.paid_amount, p.is_host, i]
        );
      }

      await client.query('commit');
      res.json({ ok: true, version: saved.rows[0].version });
    } catch (err) {
      await client.query('rollback').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }));

  app.delete('/api/asados/:id', wrap(async (req, res) => {
    await pool.query('delete from asados where id = $1', [parseId(req.params.id, 'id')]);
    res.json({ ok: true });
  }));

  app.use('/api', (req, res) => res.status(404).json({ error: 'not_found' }));

  // The page holds no data or secrets, so it is served before signing in.
  app.use(express.static(webDir));
  app.use((req, res) => res.status(404).type('text').send('Not found'));

  // Details stay in the log; clients get a plain code.
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    if (err instanceof invalid) return res.status(400).json({ error: 'invalid', field: err.field });
    if (err.code === '23505') return res.status(409).json({ error: 'duplicate' });
    if (err.status >= 400 && err.status < 500) return res.status(err.status).json({ error: 'bad_request' });
    console.error(err);
    res.status(500).json({ error: 'server_error' });
  });

  return app;
}
