// Checks everything the browser sends before it reaches the database.

export class invalid extends Error {
  constructor(field) { super('invalid ' + field); this.field = field; }
}

const MAX_ROWS = 500;
const MAX_MONEY = 9_999_999_999;   // fits numeric(12,2)

const object = (v, field) => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new invalid(field);
  return v;
};

export function parseId(v, field) {
  if (typeof v !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(v)) throw new invalid(field);
  return v;
}
const optionalId = (v, field) => (v == null || v === '' ? null : parseId(v, field));

function text(v, field, { max = 200, required = false } = {}) {
  if (v == null) v = '';
  if (typeof v !== 'string' || v.length > max || v.includes('\0')) throw new invalid(field);
  if (required && !v.trim()) throw new invalid(field);
  return v;
}

function flag(v, field, fallback = false) {
  if (v == null) return fallback;
  if (typeof v !== 'boolean') throw new invalid(field);
  return v;
}

function money(v, field, min) {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > MAX_MONEY) throw new invalid(field);
  return Math.round(v * 100) / 100;
}

function whole(v, field, max) {
  if (!Number.isInteger(v) || v < 0 || v > max) throw new invalid(field);
  return v;
}

function date(v) {
  if (v == null || v === '') return null;
  if (typeof v !== 'string' || !/^(19|20|21)\d{2}-\d{2}-\d{2}$/.test(v)) throw new invalid('event_date');
  const d = new Date(v + 'T00:00:00Z');
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) throw new invalid('event_date');
  return v;
}

// undefined = not sent (an older page): keep what is stored.
function time(v) {
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  if (typeof v !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(v)) throw new invalid('event_time');
  return v;
}

function rows(v, field, parse) {
  if (v == null) return [];
  if (!Array.isArray(v) || v.length > MAX_ROWS) throw new invalid(field);
  return v.map((r) => parse(object(r, field)));
}

export function parsePerson(body) {
  const b = object(body, 'body');
  return {
    name: text(b.name, 'name', { required: true }),
    last_name: text(b.last_name, 'last_name'),
    come_carne: flag(b.come_carne, 'come_carne', true),
    phone: phone(b.phone),
  };
}
export function parsePlace(body) {
  const b = object(body, 'body');
  return { name: text(b.name, 'name', { max: 120, required: true }).trim(), address: text(b.address, 'address', { max: 300 }).trim() };
}
export function parseSearch(body) {
  return text(object(body, 'body').q, 'q', { max: 200 }).trim().replace(/\s+/g, ' ');
}
// null = not sent, keep what is stored.
function phone(v) {
  if (v == null) return null;
  if (typeof v !== 'string' || !/^(\d{8,15})?$/.test(v)) throw new invalid('phone');
  return v;
}

// ---- What guests can send ----
export function parseGuestName(body) {
  return text(object(body, 'body').name, 'name', { max: 80, required: true }).trim().replace(/\s+/g, ' ');
}
export function parseRsvp(body) {
  const b = object(body, 'body');
  if (b.rsvp !== 'yes' && b.rsvp !== 'no') throw new invalid('rsvp');
  if (typeof b.come_carne !== 'boolean') throw new invalid('come_carne');
  return { rsvp: b.rsvp, come_carne: b.come_carne, plus: few(b.plus, 'plus'), plus_veg: few(b.plus_veg, 'plus_veg') };
}
// How many someone brings. undefined = not sent (an older page): keep what is stored.
function few(v, field) {
  return v === undefined ? undefined : whole(v, field, 10);
}
export function parseGuestExpense(body) {
  const b = object(body, 'body');
  return {
    description: text(b.description, 'description', { max: 200 }).trim(),
    price: money(b.price, 'price', 0.01),
    es_carne: flag(b.es_carne, 'es_carne'),
  };
}

// undefined = not sent (a page from before invites): keep what is stored.
function answer(v) {
  if (v === undefined || v === null || v === 'yes' || v === 'no') return v;
  throw new invalid('participants.rsvp');
}

export function parseAsadoHeader(body) {
  const b = object(body, 'body');
  return {
    name: text(b.name, 'name', { required: true }),
    event_date: date(b.event_date),
    event_time: time(b.event_time),
    place_id: b.place_id === undefined ? undefined : optionalId(b.place_id, 'place_id'),
    grams: b.grams == null ? 400 : whole(b.grams, 'grams', 5000),
  };
}

export function parseAsado(body) {
  const header = parseAsadoHeader(body);
  return {
    ...header,
    version: whole(body.version, 'version', 2_147_483_646),
    closed: flag(body.closed, 'closed', null),   // null = not sent, keep what is stored
    expenses: rows(body.expenses, 'expenses', (e) => ({
      id: parseId(e.id, 'expenses.id'),
      description: text(e.description, 'expenses.description'),
      price: money(e.price ?? 0, 'expenses.price', 0),
      es_carne: flag(e.es_carne, 'expenses.es_carne'),
      paid_by: optionalId(e.paid_by, 'expenses.paid_by'),
    })),
    participants: rows(body.participants, 'participants', (p) => ({
      id: parseId(p.id, 'participants.id'),
      person_id: optionalId(p.person_id, 'participants.person_id'),
      name: text(p.name, 'participants.name'),
      come_carne: flag(p.come_carne, 'participants.come_carne', true),
      pagado: flag(p.pagado, 'participants.pagado'),
      // Negative when the person was given money back.
      paid_amount: p.paid_amount == null ? null : money(p.paid_amount, 'participants.paid_amount', -MAX_MONEY),
      is_host: flag(p.is_host, 'participants.is_host'),
      rsvp: answer(p.rsvp),
      plus: few(p.plus, 'participants.plus'),
      plus_veg: few(p.plus_veg, 'participants.plus_veg'),
      plus_places: few(p.plus_places, 'participants.plus_places'),
    })),
    // undefined = not sent (an older page): keep what is stored.
    payments: body.payments === undefined ? undefined : rows(body.payments, 'payments', (m) => ({
      from_id: optionalId(m.from_id, 'payments.from_id') || '',
      to_id: optionalId(m.to_id, 'payments.to_id') || '',
      amount: money(m.amount, 'payments.amount', 0.01),
    })),
  };
}
