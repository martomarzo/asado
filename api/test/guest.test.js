import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { createApp } from '../app.js';
import { createGuestApp } from '../guest.js';
import { parsePublicUrl } from '../invites.js';

const token = 'test-token-0123456789', webDir = fileURLToPath(new URL('../../web', import.meta.url));
let db, host, guest, hostUrl, guestUrl, clock = 0;

before(async () => {
  db = await PGlite.create();
  await db.exec(fs.readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  // One connection, so transactions take turns as they would on separate connections.
  let last = Promise.resolve();
  const turn = () => { let done; const before = last; last = new Promise((r) => { done = r; }); return before.then(() => done); };
  const pool = {
    async query(q, v) { const done = await turn(); try { return await db.query(q, v); } finally { done(); } },
    async connect() { const release = await turn(); return { query: (q, v) => db.query(q, v), release }; },
  };
  const listen = (app) => new Promise((ok) => { const s = app.listen(0, '127.0.0.1', () => ok(s)); });
  host = await listen(createApp({ pool, token, publicUrl: 'https://asado.example.com/', webDir }));
  guest = await listen(createGuestApp({ pool, webDir, now: () => Date.now() + clock }));
  hostUrl = 'http://127.0.0.1:' + host.address().port;
  guestUrl = 'http://127.0.0.1:' + guest.address().port;
});
after(async () => { for (const s of [host, guest]) { s.close(); s.closeAllConnections(); } await db.close(); });

const request = async (url, method, path, body, headers) => {
  const r = await fetch(url + path, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body && JSON.stringify(body) });
  return { status: r.status, data: await r.json().catch(() => null), headers: r.headers };
};
const own = (method, path, body) => request(hostUrl, method, path, body, { authorization: 'Bearer ' + token });
const as = (key, method, path, body, headers) => request(guestUrl, method, '/api/invite' + path, body, { 'x-invite': key, ...headers });
const read = async (id) => (await own('GET', '/api/asados/' + id)).data;
const P = (id, name, o = {}) => ({ id, name, ...o });

// An asado with its links: { group, people: {id: {key}} }
async function party(id, participants, o = {}) {
  await own('POST', '/api/asados', { id, name: 'Asado ' + id });
  assert.equal((await own('PUT', '/api/asados/' + id, { version: 0, name: 'Asado ' + id, expenses: [], participants, ...o })).status, 200);
  return (await own('POST', `/api/asados/${id}/invites`, {})).data;
}
const saveBack = async (id, change) => {
  const a = await read(id);
  return own('PUT', '/api/asados/' + id, { ...a, ...change(a) });
};

test('the guest port has no way into the app', async () => {
  for (const path of ['/api/asados', '/api/people', '/api/session', '/api/login', '/index.html', '/app.js', '/config.js', '/guest.html', '/..%2fapi%2f.env', '/fonts/']) {
    assert.equal((await fetch(guestUrl + path, { headers: { authorization: 'Bearer ' + token } })).status, 404, path);
  }
  const page = await fetch(guestUrl + '/');
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Te invitaron/);
  assert.match(page.headers.get('content-security-policy'), /default-src 'none'/);
  assert.equal(page.headers.get('cache-control'), 'no-cache');
  for (const f of ['/guest.js', '/logic.js', '/theme.js', '/styles.css', '/fonts/figtree.woff2']) assert.equal((await fetch(guestUrl + f)).status, 200, f);
  assert.equal((await request(hostUrl, 'POST', '/api/asados/x/invites', {})).status, 401);
});

test('links are made once, for named guests only', async () => {
  const inv = await party('a', [P('a0', 'Yo', { is_host: true }), P('a1', 'Juan'), P('a2', 'Persona 1')]);
  assert.equal(inv.url, 'https://asado.example.com');
  assert.deepEqual(Object.keys(inv.people), ['a1']);
  assert.match(inv.group, /^[0-9a-f]{32}$/);
  assert.deepEqual((await own('POST', '/api/asados/a/invites', {})).data, inv);
});

test('a guest answers and manages only their own gastos', async () => {
  const inv = await party('b', [P('b0', 'Yo', { is_host: true }), P('b1', 'Juan'), P('b2', 'Caro')], { expenses: [{ id: 'be', description: 'Secreto', price: 900, paid_by: 'b2' }] });
  const juan = inv.people.b1.key;
  let r = await as(juan, 'GET', '');
  assert.deepEqual(r.data, { kind: 'person', asado: { name: 'Asado b', event_date: null, event_time: null, place: null, closed: false }, bill: null, me: { name: 'Juan', rsvp: null, come_carne: true, plus: 0, plus_veg: 0 }, expenses: [], going: [] });
  r = await as(juan, 'PUT', '/me', { rsvp: 'yes', come_carne: false, name: 'Hacker', is_host: true });
  assert.deepEqual(r.data.me, { name: 'Juan', rsvp: 'yes', come_carne: false, plus: 0, plus_veg: 0 });
  await as(juan, 'PUT', '/expenses/x1', { description: 'Hielo', price: 1500, paid_by: 'b2' });
  r = await as(juan, 'PUT', '/expenses/x1', { description: 'Hielo', price: 2000.5, es_carne: true });
  assert.deepEqual(r.data.expenses, [{ id: 'x1', description: 'Hielo', price: 2000.5, es_carne: true }]);
  assert.equal((await as(juan, 'PUT', '/expenses/be', { price: 1 })).status, 404);
  assert.equal((await as(juan, 'DELETE', '/expenses/be')).status, 200);       // nothing of theirs has that id
  const a = await read('b');
  assert.deepEqual(a.expenses.map((e) => [e.id, e.price, e.paid_by]), [['be', 900, 'b2'], ['x1', 2000.5, 'b1']]);
  assert.deepEqual(a.participants.map((p) => [p.name, p.rsvp, p.is_host]), [['Yo', null, true], ['Juan', 'yes', false], ['Caro', null, false]]);
  assert.ok(!JSON.stringify(r.data).includes('Secreto'));
  assert.deepEqual((await as(juan, 'DELETE', '/expenses/x1')).data.expenses, []);
  for (const bad of [{ price: 0 }, { price: -5 }, { price: '9' }, { price: 1, description: 'x'.repeat(201) }]) assert.equal((await as(juan, 'PUT', '/expenses/x2', bad)).status, 400);
  assert.equal((await as(juan, 'PUT', '/me', { rsvp: 'quizas', come_carne: true })).status, 400);
});

test('a gasto of another asado is out of reach', async () => {
  const one = await party('c1', [P('c1p', 'Juan')], { expenses: [{ id: 'ce', price: 100, paid_by: 'c1p' }] });
  const two = await party('c2', [P('c2p', 'Eva')]);
  assert.equal((await as(two.people.c2p.key, 'PUT', '/expenses/ce', { price: 1 })).status, 404);
  await as(two.people.c2p.key, 'DELETE', '/expenses/ce');
  assert.equal((await read('c1')).expenses[0].price, 100);
  assert.ok(one.group !== two.group);
});

test('group link: pick a free name once, or add one', async () => {
  const inv = await party('d', [P('d0', 'Yo', { is_host: true }), P('d1', 'Juan'), P('d2', 'Caro'), P('d3', 'Persona 1')]);
  let r = await as(inv.group, 'GET', '');
  assert.deepEqual(r.data.people, [{ id: 'd1', name: 'Juan', taken: false }, { id: 'd2', name: 'Caro', taken: false }]);
  const juan = (await as(inv.group, 'POST', '/join', { id: 'd1' })).data.key;
  assert.equal((await as(juan, 'GET', '')).data.me.name, 'Juan');
  assert.deepEqual((await as(inv.group, 'POST', '/join', { id: 'd1' })).data, { error: 'taken' });
  await as(inv.people.d2.key, 'PUT', '/me', { rsvp: 'yes', come_carne: true });
  assert.equal((await as(inv.group, 'POST', '/join', { id: 'd2' })).status, 409, 'answered through the personal link');
  for (const id of ['d0', 'd3', 'nope']) assert.equal((await as(inv.group, 'POST', '/join', { id })).status, 404, id);

  assert.deepEqual((await as(inv.group, 'POST', '/join', { name: ' juan ' })).data, { error: 'name_exists' });
  assert.equal((await as(inv.group, 'POST', '/join', { name: 'Persona 9' })).status, 400);
  assert.equal((await as(inv.group, 'POST', '/join', { name: ' ' })).status, 400);
  await as(inv.group, 'POST', '/join', { name: 'Leo' });       // takes the unnamed place
  await as(inv.group, 'POST', '/join', { name: 'Mia' });       // needs a new one
  assert.deepEqual((await read('d')).participants.map((p) => p.name), ['Yo', 'Juan', 'Caro', 'Leo', 'Mia']);
  assert.equal((await as(inv.group, 'PUT', '/me', { rsvp: 'no', come_carne: true })).status, 403);
  assert.equal((await as(juan, 'POST', '/join', { id: 'd2' })).status, 403);
});

test('two people picking the same name: one gets it', async () => {
  const inv = await party('e', [P('e1', 'Juan')]);
  const r = await Promise.all(Array.from({ length: 5 }, () => as(inv.group, 'POST', '/join', { id: 'e1' })));
  assert.deepEqual(r.map((x) => x.status).sort(), [200, 409, 409, 409, 409]);
});

test('closing locks guests and shows each their bill; reopening unlocks', async () => {
  const inv = await party('f', [P('f0', 'Yo', { is_host: true }), P('f1', 'Juan'), P('f2', 'Caro'), P('f3', 'Leo')], { expenses: [{ id: 'fe', price: 3000 }] });
  await as(inv.people.f1.key, 'PUT', '/expenses/fx', { price: 600 });
  await as(inv.people.f3.key, 'PUT', '/me', { rsvp: 'no', come_carne: true });
  await own('POST', '/api/asados/f/invites/sent', { participant_id: 'f1', what: 'billed' });
  await saveBack('f', () => ({ closed: true }));
  assert.equal((await own('GET', '/api/asados')).data.find((a) => a.id === 'f').closed, true, 'the list tells which are closed');
  // 3600 between the 3 who came
  assert.deepEqual((await as(inv.people.f1.key, 'GET', '')).data.bill, { share: 1200, put: 600, settled: 0, balance: 600, heads: 1, pay: [{ name: 'Yo', amount: 600 }], get: [] });
  assert.deepEqual((await as(inv.people.f2.key, 'GET', '')).data.bill, { share: 1200, put: 0, settled: 0, balance: 1200, heads: 1, pay: [{ name: 'Yo', amount: 1200 }], get: [] });
  assert.equal((await as(inv.people.f3.key, 'GET', '')).data.bill.balance, 0);
  for (const [m, p, b] of [['PUT', '/me', { rsvp: 'no', come_carne: true }], ['PUT', '/expenses/fy', { price: 5 }], ['DELETE', '/expenses/fx']]) {
    assert.deepEqual((await as(inv.people.f1.key, m, p, b)).data, { error: 'closed' }, m + p);
  }
  assert.equal((await as(inv.group, 'POST', '/join', { name: 'Tarde' })).status, 409);
  await saveBack('f', () => ({ closed: false }));
  assert.equal((await as(inv.people.f1.key, 'DELETE', '/expenses/fx')).status, 200);
  assert.equal((await own('POST', '/api/asados/f/invites', {})).data.people.f1.billed, false);
});

test('host and guests can edit at once', async () => {
  const inv = await party('g', [P('g1', 'Juan'), P('g2', 'Caro')]);
  const stale = await read('g');
  await as(inv.people.g1.key, 'PUT', '/me', { rsvp: 'yes', come_carne: false });
  assert.equal((await own('PUT', '/api/asados/g', stale)).status, 409);
  // A page from before invites doesn't send rsvp or closed: the answers stay.
  const { closed, ...old } = await read('g');
  old.participants = old.participants.map(({ rsvp, ...p }) => p);
  assert.equal((await own('PUT', '/api/asados/g', old)).status, 200);
  assert.equal((await read('g')).participants[0].rsvp, 'yes');
  assert.equal((await as(inv.people.g1.key, 'GET', '')).status, 200, 'links survive a save');
});

test('a guest brings people: they count, pay and take free places', async () => {
  const inv = await party('k', [P('k0', 'Yo', { is_host: true }), P('k1', 'Juan'), P('k2', 'Caro'), P('k3', 'Persona 1')], { expenses: [{ id: 'ke', price: 5000 }] });
  const juan = inv.people.k1.key, me = (o) => as(juan, 'PUT', '/me', { rsvp: 'yes', come_carne: true, ...o });
  assert.deepEqual((await me({ plus: 2, plus_veg: 1 })).data.me, { name: 'Juan', rsvp: 'yes', come_carne: true, plus: 2, plus_veg: 1 });
  assert.deepEqual((await read('k')).participants.map((p) => [p.name, p.plus, p.plus_veg, p.plus_places]), [['Yo', 0, 0, 0], ['Juan', 2, 1, 1], ['Caro', 0, 0, 0]]);
  // Pages from before this keep it: the guest's and the host's.
  assert.equal((await me({})).data.me.plus, 2);
  await saveBack('k', (a) => ({ participants: a.participants.map(({ plus, plus_veg, plus_places, ...p }) => p) }));
  assert.deepEqual((await as(juan, 'GET', '')).data.me.plus, 2);
  assert.deepEqual((await as(inv.people.k2.key, 'GET', '')).data.going, ['Juan +2']);
  await saveBack('k', () => ({ closed: true }));
  assert.deepEqual((await as(juan, 'GET', '')).data.bill, { share: 3000, put: 0, settled: 0, balance: 3000, heads: 3, pay: [{ name: 'Yo', amount: 3000 }], get: [] });
  await saveBack('k', () => ({ closed: false }));
  await me({ plus: 0 });
  assert.deepEqual((await read('k')).participants.map((p) => [p.name, p.plus, p.plus_veg]), [['Yo', 0, 0], ['Juan', 0, 0], ['Caro', 0, 0], ['Persona 1', 0, 0]]);
  for (const bad of [{ plus: 11 }, { plus: -1 }, { plus: 1.5 }, { plus: '2' }, { plus: null }]) assert.equal((await me(bad)).status, 400, JSON.stringify(bad));
});

test('changed links, removed people and deleted asados lose access', async () => {
  const inv = await party('h', [P('h1', 'Juan'), P('h2', 'Caro')]);
  const next = (await own('POST', '/api/asados/h/invites/reset', { participant_id: 'h1' })).data;
  assert.equal((await as(inv.people.h1.key, 'GET', '')).status, 404);
  assert.equal((await as(next.people.h1.key, 'GET', '')).status, 200);
  const group = (await own('POST', '/api/asados/h/invites/reset', {})).data.group;
  assert.equal((await as(inv.group, 'GET', '')).status, 404);
  assert.equal((await as(group, 'GET', '')).status, 200);
  await saveBack('h', (a) => ({ participants: a.participants.filter((p) => p.id !== 'h2') }));
  assert.equal((await as(inv.people.h2.key, 'GET', '')).status, 404);
  await own('DELETE', '/api/asados/h');
  assert.equal((await as(group, 'GET', '')).status, 404);
  assert.equal((await as(next.people.h1.key, 'GET', '')).status, 404);
});

test('guests are limited: size, count, other sites, guessing', async () => {
  const inv = await party('i', [P('i1', 'Juan')]);
  const key = inv.people.i1.key;
  for (let i = 0; i < 40; i++) assert.equal((await as(key, 'PUT', '/expenses/i' + i, { price: 1 })).status, 200);
  assert.deepEqual((await as(key, 'PUT', '/expenses/i40', { price: 1 })).data, { error: 'full' });
  assert.equal((await as(key, 'PUT', '/expenses/i0', { price: 2 })).status, 200, 'editing still works');
  assert.equal((await as(key, 'PUT', '/me', { rsvp: 'yes', come_carne: true }, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await as(key, 'PUT', '/expenses/i0', { price: 2, description: 'x'.repeat(9000) })).status, 413);

  const from = { 'x-forwarded-for': '10.1.1.1' };
  for (const bad of ['', 'x', key.toUpperCase() + '0', "' or 1=1 --"]) assert.equal((await as(bad, 'GET', '', undefined, from)).status, 404);
  for (let i = 0; i < 56; i++) await as('0'.repeat(32), 'GET', '', undefined, from);
  assert.equal((await as(key, 'GET', '', undefined, from)).status, 429);
  assert.equal((await as(key, 'GET', '')).status, 200, 'other people are not affected');
  clock = 16 * 60 * 1000;
  assert.equal((await as(key, 'GET', '', undefined, from)).status, 200);
  clock = 0;
});

test('phone numbers are kept, and never shown to guests', async () => {
  await own('POST', '/api/people', { id: 'r1', name: 'Juan', phone: '5491123456789' });
  await own('PUT', '/api/people/r1', { name: 'Juan', come_carne: false });     // without phone: stays
  assert.equal((await own('GET', '/api/people')).data[0].phone, '5491123456789');
  assert.equal((await own('PUT', '/api/people/r1', { name: 'Juan', phone: '+54 9' })).status, 400);
  const inv = await party('j', [P('j1', 'Juan', { person_id: 'r1' })]);
  for (const key of [inv.group, inv.people.j1.key]) assert.ok(!JSON.stringify((await as(key, 'GET', '')).data).includes('549112'));
  await own('PUT', '/api/people/r1', { name: 'Juan', phone: '' });
  assert.equal((await own('GET', '/api/people')).data[0].phone, '');
});

test('guests see when, where, and who owes them', async () => {
  await own('POST', '/api/places', { id: 'pl', name: 'Lo de Juan', address: 'Siempreviva 742' });
  const inv = await party('w', [P('w0', 'Yo', { is_host: true }), P('w1', 'Juan'), P('w2', 'Caro')], { event_date: '2026-10-04', event_time: '13:00', place_id: 'pl', expenses: [{ id: 'we', price: 3000, paid_by: 'w1' }] });
  for (const key of [inv.group, inv.people.w1.key]) {
    assert.deepEqual((await as(key, 'GET', '')).data.asado, { name: 'Asado w', event_date: '2026-10-04', event_time: '13:00', place: { name: 'Lo de Juan', address: 'Siempreviva 742' }, closed: false });
  }
  await saveBack('w', () => ({ closed: true, payments: [{ from_id: 'w2', to_id: 'w1', amount: 1000 }] }));
  const { bill } = (await as(inv.people.w1.key, 'GET', '')).data;
  assert.deepEqual([bill.balance, bill.settled, bill.get, bill.pay], [-1000, -1000, [{ name: 'Yo', amount: 1000 }], []]);
  assert.equal((await as(inv.people.w2.key, 'GET', '')).data.bill.balance, 0);
});

test('a wrong PUBLIC_URL turns invites off instead of breaking the app', () => {
  const quiet = console.error; console.error = () => {};
  for (const v of [undefined, '', 'asado.example.com', 'http://asado.example.com', 'javascript:alert(1)']) assert.equal(parsePublicUrl(v), null, v);
  console.error = quiet;
});
