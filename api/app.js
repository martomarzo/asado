import crypto from 'node:crypto';
import express from 'express';
import { baseApp, errors, limiter, Refused, same, sha, wrap } from './http.js';
import { addInviteRoutes, parsePublicUrl } from './invites.js';
import { addPlaceRoutes } from './places.js';
import { readAsado, rules } from './store.js';
import { parseAsado, parseAsadoHeader, parseId, parsePerson } from './validate.js';

// The page waits for a server at least this new: right after a deploy it can load before the
// new server is up, and an older one would drop the payments. Same number in web/app.js.
const API_VERSION = 2;
const COOKIE = 'asado_session';
const SESSION_DAYS = 180;
const MAX_PER_IP = 10;       // failed sign-ins per address and window
const MAX_TOTAL = 100;       // failed sign-ins overall and window (spoofed addresses)

// Refuse to start with missing, placeholder or guessable secrets.
export function checkSecrets({ token, password }) {
  if (!token || token.length < 16 || /CHANGE_ME/i.test(token)) {
    throw new Error('API_TOKEN must be a random value of at least 16 characters (openssl rand -hex 32)');
  }
  if (password && (password.length < 10 || /CHANGE_ME/i.test(password))) {
    throw new Error('APP_PASSWORD must be at least 10 characters');
  }
}

export function createApp({ pool, token, password, publicUrl, webDir, locationKey, fetch, now = Date.now }) {
  checkSecrets({ token, password });
  const loginSecret = password || token;
  // Changing either secret signs every device out.
  const sessionKey = sha(`asado-session|${token}|${loginSecret}`);
  const sign = (exp) => crypto.createHmac('sha256', sessionKey).update(String(exp)).digest('base64url');

  const app = baseApp();
  app.use('/api', express.json({ limit: '512kb' }));

  // ---- Sign-in ----
  const failures = limiter(now);   // per address; '*' is the overall counter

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

  app.get('/api/session', (req, res) => res.json({ app: 'asado', version: API_VERSION, signedIn: signedIn(req) }));

  app.post('/api/login', (req, res) => {
    if (failures.over(req.ip, MAX_PER_IP) || failures.over('*', MAX_TOTAL)) {
      return res.status(429).json({ error: 'too_many_attempts' });
    }
    const given = req.body && req.body.password;
    if (typeof given !== 'string' || !same(given, loginSecret)) {
      failures.add(req.ip); failures.add('*');
      return res.status(401).json({ error: 'wrong_password' });
    }
    failures.reset(req.ip);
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

  // ---- People (persistent roster) ----
  app.get('/api/people', wrap(async (req, res) => {
    const { rows } = await pool.query('select id, name, last_name, come_carne, phone, is_me from people order by name, last_name');
    res.json(rows);
  }));

  app.post('/api/people', wrap(async (req, res) => {
    const id = parseId(req.body && req.body.id, 'id');
    const p = parsePerson(req.body);
    await pool.query(
      `insert into people (id, name, last_name, come_carne, phone) values ($1, $2, $3, $4, coalesce($5, ''))
       on conflict (id) do update set name = excluded.name, last_name = excluded.last_name, come_carne = excluded.come_carne,
         phone = coalesce($5, people.phone)`,
      [id, p.name, p.last_name, p.come_carne, p.phone]
    );
    res.json({ ok: true, id });
  }));

  app.put('/api/people/:id', wrap(async (req, res) => {
    const id = parseId(req.params.id, 'id');
    const p = parsePerson(req.body);
    const { rows } = await pool.query(
      'update people set name = $2, last_name = $3, come_carne = $4, phone = coalesce($5, phone) where id = $1 returning id',
      [id, p.name, p.last_name, p.come_carne, p.phone]
    );
    if (!rows.length) return res.status(404).json({ error: 'not_found' });
    res.json({ ok: true });
  }));

  app.delete('/api/people/:id', wrap(async (req, res) => {
    const id = parseId(req.params.id, 'id');
    await pool.query('delete from people where id = $1 and not is_me', [id]);
    if ((await pool.query('select 1 from people where id = $1', [id])).rows.length) throw new Refused(409, 'organizer');
    res.json({ ok: true });
  }));

  // ---- Asados ----
  app.get('/api/asados', wrap(async (req, res) => {
    const { rows } = await pool.query(
      `select a.id, a.name, a.event_date::text as event_date, to_char(a.event_time, 'HH24:MI') as event_time, a.place_id, a.closed, a.updated_at from asados a
       order by coalesce(a.event_date, a.created_at::date) desc, a.created_at desc`
    );
    res.json(rows);
  }));

  app.post('/api/asados', wrap(async (req, res) => {
    const id = parseId(req.body && req.body.id, 'id');
    const a = parseAsadoHeader(req.body);
    await pool.query('insert into asados (id, name, event_date, grams, event_time, place_id) values ($1, $2, $3, $4, $5, (select id from places where id = $6))',
      [id, a.name, a.event_date, a.grams, a.event_time ?? null, a.place_id ?? null]);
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
        `update asados set name = $3, event_date = $4, grams = $5, closed = coalesce($6, closed),
           event_time = case when $7::boolean then $8::time else event_time end,
           place_id = case when $9::boolean then (select id from places where id = $10) else place_id end, version = version + 1, updated_at = now()
         where id = $1 and version = $2 returning version`,
        [id, a.version, a.name, a.event_date, a.grams, a.closed,
          a.event_time !== undefined, a.event_time ?? null, a.place_id !== undefined, a.place_id ?? null]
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

      // What an older page doesn't send stays as it was.
      const before = await client.query('select id, rsvp, plus, plus_veg, plus_places from asado_participants where asado_id = $1', [id]);
      const stored = new Map(before.rows.map((p) => [p.id, p]));
      const kept = (p, field, none) => (p[field] === undefined ? stored.get(p.id)?.[field] ?? none : p[field]);
      await client.query('delete from asado_participants where asado_id = $1', [id]);
      for (const [i, p] of a.participants.entries()) {
        const plus = kept(p, 'plus', 0);
        // The subselect drops links to roster people that were deleted meanwhile.
        await client.query(
          `insert into asado_participants
             (id, asado_id, person_id, name, come_carne, pagado, paid_amount, is_host, rsvp, position, plus, plus_veg, plus_places)
           values ($1, $2, (select id from people where id = $3), $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
          [p.id, id, p.person_id, p.name, p.come_carne, p.pagado, p.paid_amount, p.is_host,
            kept(p, 'rsvp', null), i, plus, Math.min(plus, kept(p, 'plus_veg', 0)), Math.min(plus, kept(p, 'plus_places', 0))]
        );
      }
      if (a.payments) {
        await client.query('delete from payments where asado_id = $1', [id]);
        for (const m of a.payments) {
          await client.query('insert into payments (asado_id, from_id, to_id, amount) values ($1, $2, $3, $4)', [id, m.from_id, m.to_id, m.amount]);
        }
      }
      // Removed people's links stop working; reopening means the bills go out again.
      await client.query(
        'delete from invites where asado_id = $1 and participant_id not in (select id from asado_participants where asado_id = $1)', [id]);
      if (a.closed === false) await client.query('update invites set billed = false where asado_id = $1 and billed', [id]);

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

  addPlaceRoutes(app, { pool, key: locationKey, fetch });
  addInviteRoutes(app, { pool, publicUrl: parsePublicUrl(publicUrl), rules: rules(webDir) });

  app.use('/api', (req, res) => res.status(404).json({ error: 'not_found' }));

  // The page holds no data or secrets, so it is served before signing in.
  app.use(express.static(webDir));
  app.use((req, res) => res.status(404).type('text').send('Not found'));

  errors(app);
  return app;
}
