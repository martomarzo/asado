// Database pieces and rules used by both apps.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

export const newKey = () => crypto.randomBytes(16).toString('hex');

// The money rules live in web/logic.js, a plain browser script. Running that same file here
// means a guest always sees the amount the host sees. web/ is updated without a restart, so
// a newer file is picked up.
export function rules(webDir) {
  const file = path.join(webDir, 'logic.js');
  let loaded = null, stamp = 0;
  return () => {
    const { mtimeMs } = fs.statSync(file);
    if (!loaded || mtimeMs !== stamp) {
      // It makes ids for new places with crypto.
      const context = vm.createContext({ crypto: crypto.webcrypto });
      vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
      loaded = context.Asado;
      stamp = mtimeMs;
    }
    return loaded;
  };
}

export async function transaction(pool, fn) {
  const client = await pool.connect();
  try {
    await client.query('begin');
    const result = await fn(client);
    await client.query('commit');
    return result;
  } catch (err) {
    await client.query('rollback').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function readAsado(db, id) {
  const a = await db.query(
    `select a.id, a.name, a.event_date::text as event_date, to_char(a.event_time, 'HH24:MI') as event_time, a.grams, a.closed, a.version,
       a.place_id, case when p.id is null then null else json_build_object('name', p.name, 'address', p.address) end as place
     from asados a left join places p on p.id = a.place_id where a.id = $1`, [id]);
  if (!a.rows.length) return null;
  const expenses = await db.query(
    `select id, description, price::float8 as price, es_carne, paid_by
     from expenses where asado_id = $1 order by position`, [id]);
  const participants = await db.query(
    `select id, person_id, name, come_carne, pagado, paid_amount::float8 as paid_amount, is_host, rsvp, plus, plus_veg, plus_places
     from asado_participants where asado_id = $1 order by position`, [id]);
  const payments = await db.query(
    'select from_id, to_id, amount::float8 as amount from payments where asado_id = $1 order by from_id, to_id', [id]);
  return { ...a.rows[0], expenses: expenses.rows, participants: participants.rows, payments: payments.rows };
}
