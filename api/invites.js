// The owner's side of invites: creating links, changing them, and noting what was sent.
import { Refused, wrap } from './http.js';
import { newKey, transaction } from './store.js';
import { invalid, parseId } from './validate.js';

// Where guests open their links. Wrong or missing only turns invites off, never the app.
export function parsePublicUrl(value) {
  if (!value) return null;
  try {
    const u = new URL(value);
    if (u.protocol === 'https:' || u.hostname === 'localhost') return u.origin;
  } catch { /* reported below */ }
  console.error('PUBLIC_URL must look like https://asado.example.com; invites are off');
  return null;
}

export function addInviteRoutes(app, { pool, publicUrl, rules }) {
  const locked = (req, fn) => transaction(pool, async (db) => {
    const id = parseId(req.params.id, 'id');
    const { rows } = await db.query('select id, invite_key from asados where id = $1 for update', [id]);
    if (!rows.length) throw new Refused(404, 'not_found');
    return fn(db, rows[0]);
  });
  async function list(db, id) {
    const a = await db.query('select invite_key from asados where id = $1', [id]);
    const { rows } = await db.query('select participant_id, key, claimed, sent, billed from invites where asado_id = $1', [id]);
    const people = Object.fromEntries(rows.map(({ participant_id, ...rest }) => [participant_id, rest]));
    return { url: publicUrl, group: a.rows[0].invite_key, people };
  }

  // Makes sure the group and everybody with a name has a link, and returns them all.
  app.post('/api/asados/:id/invites', wrap(async (req, res) => {
    if (!publicUrl) return res.json({ url: null });
    res.json(await locked(req, async (db, a) => {
      if (!a.invite_key) await db.query('update asados set invite_key = $2 where id = $1', [a.id, newKey()]);
      const { rows } = await db.query(
        `select id, name from asado_participants p where asado_id = $1 and not is_host
         and not exists (select 1 from invites i where i.participant_id = p.id)`, [a.id]);
      for (const p of rows) {
        if (rules().isUnnamed({ nombre: p.name })) continue;
        await db.query('insert into invites (participant_id, asado_id, key) values ($1, $2, $3)', [p.id, a.id, newKey()]);
      }
      return list(db, a.id);
    }));
  }));

  // Replaces a link; the old one stops working. Without participant_id: the group's.
  app.post('/api/asados/:id/invites/reset', wrap(async (req, res) => {
    const who = req.body && req.body.participant_id;
    res.json(await locked(req, async (db, a) => {
      if (who == null) await db.query('update asados set invite_key = $2 where id = $1', [a.id, newKey()]);
      else {
        await db.query(
          `update invites set key = $3, claimed = false, sent = false, billed = false
           where asado_id = $1 and participant_id = $2`, [a.id, parseId(who, 'participant_id'), newKey()]);
      }
      return list(db, a.id);
    }));
  }));

  // The host opened WhatsApp for this person, with the invite or with the bill.
  app.post('/api/asados/:id/invites/sent', wrap(async (req, res) => {
    const { participant_id, what } = req.body || {};
    if (what !== 'sent' && what !== 'billed') throw new invalid('what');
    await pool.query(`update invites set ${what} = true where asado_id = $1 and participant_id = $2`,
      [parseId(req.params.id, 'id'), parseId(participant_id, 'participant_id')]);
    res.json({ ok: true });
  }));
}
