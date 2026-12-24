// The public side: what someone with an invite link can see and do. It runs on its own port
// and knows nothing about signing in, so the tunnel can never reach the owner's app.
import express from 'express';
import { baseApp, errors, limiter, Refused, wrap } from './http.js';
import { newKey, readAsado, rules as loadRules, transaction } from './store.js';
import { parseId, parseGuestExpense, parseGuestName, parseRsvp } from './validate.js';

const MAX_WRONG = 60;        // unknown links per address and 15 minutes
const MAX_WRITES = 300;      // changes per address and 15 minutes (a party can share one)
const MAX_PEOPLE = 200;
const MAX_EXPENSES = 500;    // per asado, the same limit the owner's app has
const MAX_OWN = 40;          // per guest

const FILES = {
  '/': 'guest.html', '/guest.js': 'guest.js', '/logic.js': 'logic.js', '/theme.js': 'theme.js', '/styles.css': 'styles.css',
  '/fonts/alfa-slab-one.woff2': 'fonts/alfa-slab-one.woff2', '/fonts/figtree.woff2': 'fonts/figtree.woff2',
};

export function createGuestApp({ pool, webDir, now = Date.now }) {
  const rules = loadRules(webDir);
  const limit = limiter(now);
  const app = baseApp();
  app.use((req, res, next) => { res.set('X-Robots-Tag', 'noindex, nofollow'); next(); });
  app.use('/api', express.json({ limit: '8kb' }));

  // Who the link belongs to: { asado, person } or, for the group link, { asado, person: null }.
  async function follow(db, req) {
    const key = req.get('x-invite') || '';
    if (limit.over('wrong ' + req.ip, MAX_WRONG)) throw new Refused(429, 'too_many_attempts');
    if (/^[0-9a-f]{32}$/.test(key)) {
      const { rows } = await db.query(
        `select asado_id as asado, participant_id as person from invites where key = $1
         union all select id, null from asados where invite_key = $1`, [key]);
      if (rows.length) return rows[0];
    }
    limit.add('wrong ' + req.ip);
    throw new Refused(404, 'bad_link');
  }

  const unnamed = (p) => rules().isUnnamed({ nombre: p.name });
  const header = (a) => ({ name: a.name, event_date: a.event_date, event_time: a.event_time, place: a.place, closed: a.closed });

  async function groupView(db, a) {
    const { rows } = await db.query('select participant_id from invites where asado_id = $1 and claimed', [a.id]);
    const taken = new Set(rows.map((r) => r.participant_id));
    return {
      kind: 'group', asado: header(a),
      people: a.participants.filter((p) => !p.is_host && !unnamed(p)).map((p) => ({ id: p.id, name: p.name, taken: taken.has(p.id) })),
    };
  }
  function personView(a, id) {
    const me = a.participants.find((p) => p.id === id);
    if (!me) throw new Refused(404, 'bad_link');
    let bill = null;
    if (a.closed) {
      const { share, put, settled, balance, pay, get } = rules().split(rules().fromRows(a)).people[id];
      const named = (list) => Array.from(list, (m) => ({ name: a.participants.find((p) => p.id === m.id)?.name || 'Quien organiza', amount: m.amount }));
      bill = { share, put, settled, balance, heads: me.rsvp === 'no' ? 0 : 1 + me.plus, pay: named(pay), get: named(get) };
    }
    return {
      kind: 'person', asado: header(a), bill,
      me: { name: me.name, rsvp: me.rsvp, come_carne: me.come_carne, plus: me.plus, plus_veg: me.plus_veg },
      expenses: a.expenses.filter((e) => e.paid_by === id).map(({ paid_by, ...e }) => e),
      going: a.participants.filter((p) => p.rsvp === 'yes' && p.id !== id && !unnamed(p)).map((p) => p.name + (p.plus ? ' +' + p.plus : '')),
    };
  }

  app.get('/api/invite', wrap(async (req, res) => {
    const link = await follow(pool, req);
    const a = await readAsado(pool, link.asado);
    if (!a) throw new Refused(404, 'bad_link');
    res.json(link.person ? personView(a, link.person) : await groupView(pool, a));
  }));

  // Every change: one at a time per asado, only while it is open, and with a new version so
  // the host's app notices instead of overwriting it.
  const change = (kind, fn) => wrap(async (req, res) => {
    if (limit.over('write ' + req.ip, MAX_WRITES)) throw new Refused(429, 'too_many_attempts');
    limit.add('write ' + req.ip);
    res.json(await transaction(pool, async (db) => {
      const { asado } = await follow(db, req);
      await db.query('select 1 from asados where id = $1 for update', [asado]);
      const link = await follow(db, req);      // the host may have changed the link meanwhile
      if (kind !== (link.person ? 'person' : 'group')) throw new Refused(403, 'wrong_link');
      const a = await readAsado(db, asado);
      if (a.closed) throw new Refused(409, 'closed');
      const result = await fn(db, a, link.person, req);
      await db.query('update asados set version = version + 1, updated_at = now() where id = $1', [asado]);
      return result || personView(await readAsado(db, asado), link.person);
    }));
  });

  // Group link: "I'm this one" or "I'm not on the list". Answers with their personal link.
  app.post('/api/invite/join', change('group', async (db, a, _, req) => {
    const { rows } = await db.query('select participant_id, key, claimed from invites where asado_id = $1', [a.id]);
    const invites = new Map(rows.map((r) => [r.participant_id, r]));
    let id;
    if (req.body && req.body.id != null) {
      id = parseId(req.body.id, 'id');
      const p = a.participants.find((x) => x.id === id);
      if (!p || p.is_host || unnamed(p)) throw new Refused(404, 'not_found');
      if (invites.get(id)?.claimed) throw new Refused(409, 'taken');
    } else {
      const name = parseGuestName(req.body);
      if (rules().isUnnamed({ nombre: name })) throw new Refused(400, 'bad_name');
      const low = name.toLowerCase();
      if (a.participants.some((p) => p.name.trim().toLowerCase() === low)) throw new Refused(409, 'name_exists');
      const payers = new Set([...a.expenses.map((e) => e.paid_by), ...a.payments.flatMap((m) => [m.from_id, m.to_id])]);
      const free = a.participants.find((p) => unnamed(p) && !p.is_host && p.rsvp !== 'no'
        && !p.pagado && !p.paid_amount && !p.plus && !payers.has(p.id) && !invites.has(p.id));
      if (free) {
        id = free.id;
        await db.query('update asado_participants set name = $2, person_id = null where id = $1', [id, name]);
      } else {
        if (a.participants.length >= MAX_PEOPLE) throw new Refused(409, 'full');
        id = newKey();
        await db.query(
          `insert into asado_participants (id, asado_id, name, paid_amount, position)
           values ($1, $2, $3, 0, (select coalesce(max(position), -1) + 1 from asado_participants where asado_id = $2))`,
          [id, a.id, name]);
      }
    }
    const key = invites.get(id)?.key || newKey();
    await db.query(
      `insert into invites (participant_id, asado_id, key, claimed) values ($1, $2, $3, true)
       on conflict (participant_id) do update set claimed = true`, [id, a.id, key]);
    return { key };
  }));

  app.put('/api/invite/me', change('person', async (db, a, me, req) => {
    const { rsvp, come_carne, plus, plus_veg } = parseRsvp(req.body);
    const state = rules().fromRows(a);
    const p = state.personas.find((x) => x.id === me);
    if (plus !== undefined && plus !== p.plus) {      // may take or give back unnamed places
      rules().setPlus(state, p, plus);
      const left = new Set(state.personas.map((x) => x.id)), had = new Set(a.participants.map((x) => x.id));
      const gone = a.participants.filter((x) => !left.has(x.id)).map((x) => x.id);
      for (const id of gone) {
        await db.query('delete from asado_participants where id = $1 and asado_id = $2', [id, a.id]);
        await db.query('delete from invites where participant_id = $1 and asado_id = $2', [id, a.id]);
      }
      for (const x of state.personas.filter((y) => !had.has(y.id))) {
        await db.query(
          `insert into asado_participants (id, asado_id, name, paid_amount, position)
           values ($1, $2, $3, 0, (select coalesce(max(position), -1) + 1 from asado_participants where asado_id = $2))`,
          [x.id, a.id, x.nombre]);
      }
    }
    await db.query('update asado_participants set rsvp = $2, come_carne = $3, plus = $4, plus_veg = $5, plus_places = $6 where id = $1',
      [me, rsvp, come_carne, p.plus, Math.min(p.plus, plus_veg ?? p.plusVeg), p.plusPlaces]);
    await db.query('update invites set claimed = true where participant_id = $1', [me]);
  }));

  // The id comes from the browser, so sending the same gasto twice doesn't duplicate it.
  app.put('/api/invite/expenses/:id', change('person', async (db, a, me, req) => {
    const id = parseId(req.params.id, 'id');
    const e = parseGuestExpense(req.body);
    const mine = a.expenses.filter((x) => x.paid_by === me);
    if (!mine.some((x) => x.id === id) && (mine.length >= MAX_OWN || a.expenses.length >= MAX_EXPENSES)) throw new Refused(409, 'full');
    const { rows } = await db.query(
      `insert into expenses (id, asado_id, description, price, es_carne, paid_by, position)
       values ($1, $2, $3, $4, $5, $6, (select coalesce(max(position), -1) + 1 from expenses where asado_id = $2))
       on conflict (id) do update set description = excluded.description, price = excluded.price, es_carne = excluded.es_carne
       where expenses.asado_id = $2 and expenses.paid_by = $6 returning id`,
      [id, a.id, e.description, e.price, e.es_carne, me]);
    if (!rows.length) throw new Refused(404, 'not_found');
  }));
  app.delete('/api/invite/expenses/:id', change('person', async (db, a, me, req) => {
    await db.query('delete from expenses where id = $1 and asado_id = $2 and paid_by = $3', [parseId(req.params.id, 'id'), a.id, me]);
  }));

  app.use('/api', (req, res) => res.status(404).json({ error: 'not_found' }));

  // Only these files, not the whole folder. "no-cache" so Cloudflare doesn't hold old ones.
  app.get(Object.keys(FILES), (req, res) => {
    const file = Object.hasOwn(FILES, req.path) && FILES[req.path];
    if (!file) return res.status(404).type('text').send('Not found');
    res.set('Cache-Control', file.startsWith('fonts/') ? 'public, max-age=2592000' : 'no-cache');
    res.sendFile(file, { root: webDir, cacheControl: false });
  });
  app.use((req, res) => res.status(404).type('text').send('Not found'));
  errors(app);
  return app;
}
