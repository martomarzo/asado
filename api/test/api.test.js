import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { checkSecrets, createApp } from '../app.js';

const token = 'test-token-0123456789', password = 'una clave larga';
let db, server, url, cookie, clock = 0;

before(async () => {
  db = await PGlite.create();
  const schema = fs.readFileSync(new URL('../schema.sql', import.meta.url), 'utf8');
  await db.exec(schema);
  await db.exec(schema);   // applied on every start, so it must be repeatable
  const pool = { query: (q, v) => db.query(q, v), connect: async () => ({ query: pool.query, release() {} }) };
  const app = createApp({ pool, token, password, webDir: fileURLToPath(new URL('../../web', import.meta.url)), now: () => Date.now() + clock });
  await new Promise((ok) => { server = app.listen(0, '127.0.0.1', ok); });
  url = 'http://127.0.0.1:' + server.address().port;
  const r = await raw('POST', '/api/login', { password });
  cookie = r.headers.get('set-cookie').split(';')[0];
});
after(async () => { server.close(); server.closeAllConnections(); await db.close(); });

const raw = (method, path, body, headers = {}) => fetch(url + path, {
  method, headers: { 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
});
const call = async (method, path, body, headers) => {
  const r = await raw(method, path, body, { cookie, ...headers });
  return { status: r.status, data: await r.json() };
};
const save = (id, o = {}) => call('PUT', '/api/asados/' + id, { version: 0, name: 'A', expenses: [], participants: [], ...o });
const create = (id) => call('POST', '/api/asados', { id, name: 'A' });

test('data needs a sign-in', async () => {
  for (const path of ['/api/asados', '/api/people', '/api/asados/x', '/api/nope']) assert.equal((await raw('GET', path)).status, 401, path);
  assert.equal((await raw('GET', '/api/asados', undefined, { cookie: cookie + 'x' })).status, 401);
  assert.equal((await raw('GET', '/api/asados', undefined, { cookie: 'asado_session=99999999999999.abc' })).status, 401);
  assert.equal((await raw('GET', '/api/asados', undefined, { authorization: 'Bearer nope' })).status, 401);
  assert.equal((await raw('GET', '/api/asados', undefined, { authorization: 'Bearer ' + token })).status, 200);
  assert.equal((await call('GET', '/api/asados')).status, 200);
});

test('the session expires', async () => {
  clock = 181 * 24 * 3600 * 1000;
  assert.equal((await call('GET', '/api/asados')).status, 401);
  clock = 0;
});

test('nothing public contains the token', async () => {
  assert.equal((await raw('GET', '/config.js')).status, 404);
  for (const path of ['/', '/app.js', '/logic.js', '/theme.js', '/api/session']) {
    const text = await (await raw('GET', path)).text();
    assert.ok(!text.includes(token) && !text.includes(password), path);
  }
});

test('cookie and headers are locked down', async () => {
  const r = await raw('POST', '/api/login', { password }, { 'x-forwarded-proto': 'https' });
  assert.match(r.headers.get('set-cookie'), /HttpOnly/);
  assert.match(r.headers.get('set-cookie'), /Secure/);
  assert.match(r.headers.get('set-cookie'), /SameSite=Strict/);
  assert.ok(r.headers.get('strict-transport-security'));
  const page = await raw('GET', '/', undefined, { origin: 'http://evil.example' });
  assert.equal(page.headers.get('access-control-allow-origin'), null);
  assert.equal(page.headers.get('x-powered-by'), null);
  assert.match(page.headers.get('content-security-policy'), /script-src 'self'(;|$)/);
});

test('the app can be installed on a phone', async () => {
  const page = await raw('GET', '/');
  assert.match(page.headers.get('content-security-policy'), /manifest-src 'self'/);
  const r = await raw('GET', '/app.webmanifest');
  assert.match(r.headers.get('content-type'), /application\/manifest\+json/);
  const m = await r.json();
  assert.equal(m.display, 'standalone');
  for (const src of [...m.icons.map((i) => i.src), 'icons/apple.png']) {
    const icon = await raw('GET', '/' + src);
    assert.equal(icon.status, 200, src);
    assert.equal(icon.headers.get('content-type'), 'image/png', src);
  }
});

test('other sites cannot change anything', async () => {
  await create('csrf');
  for (const h of [{ origin: 'http://evil.example' }, { 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'same-site' }, { origin: 'null' }]) {
    assert.equal((await call('DELETE', '/api/asados/csrf', undefined, h)).status, 403);
  }
  assert.equal((await call('GET', '/api/asados/csrf')).status, 200);
});

test('password guessing is slowed down', async () => {
  const ip = { 'x-forwarded-for': '10.9.9.9' };
  for (let i = 0; i < 10; i++) assert.equal((await raw('POST', '/api/login', { password: 'x' + i }, ip)).status, 401);
  assert.equal((await raw('POST', '/api/login', { password }, ip)).status, 429);
  assert.equal((await raw('POST', '/api/login', { password }, { 'x-forwarded-for': '10.9.9.8' })).status, 200);
  clock = 16 * 60 * 1000;
  assert.equal((await raw('POST', '/api/login', { password }, ip)).status, 200);
  clock = 0;
});

test('weak or placeholder secrets stop the server from starting', () => {
  for (const s of [{}, { token: 'short' }, { token: 'CHANGE_ME_LONG_RANDOM' }, { token, password: 'corta' }, { token, password: 'CHANGE_ME_PASSWORD' }]) {
    assert.throws(() => checkSecrets(s));
  }
  checkSecrets({ token }); checkSecrets({ token, password: '' });
});

test('an asado round-trips', async () => {
  await create('rt');
  const body = {
    name: 'Domingo', event_date: '2026-10-04', grams: 500, closed: false,
    expenses: [{ id: 'e1', description: 'Vacío', price: 45000.5, es_carne: true, paid_by: 'p1' }],
    participants: [{ id: 'p1', person_id: null, name: 'Ana', come_carne: false, pagado: true, paid_amount: -120.25, is_host: true, rsvp: 'yes', plus: 2, plus_veg: 1, plus_places: 0 }],
  };
  assert.deepEqual((await save('rt', body)).data, { ok: true, version: 1 });
  assert.deepEqual((await call('GET', '/api/asados/rt')).data, { id: 'rt', version: 1, ...body });
});

test('a stale save is refused and changes nothing', async () => {
  await create('v');
  assert.equal((await save('v', { name: 'primero' })).data.version, 1);
  const r = await save('v', { name: 'segundo' });
  assert.equal(r.status, 409);
  assert.equal(r.data.asado.name, 'primero');
  assert.equal((await save('v', { version: 1, name: 'segundo' })).data.version, 2);
  assert.equal((await save('borrado')).status, 404);
});

test('a deleted roster person does not block saving', async () => {
  await create('fk');
  await call('POST', '/api/people', { id: 'r1', name: 'Juan' });
  await call('DELETE', '/api/people/r1');
  assert.equal((await save('fk', { participants: [{ id: 'fk1', person_id: 'r1', name: 'Juan' }] })).status, 200);
  assert.equal((await call('GET', '/api/asados/fk')).data.participants[0].person_id, null);
});

test('bad input is refused without leaking details', async () => {
  await create('bad');
  const cases = [
    { expenses: [{ id: 'b', price: -1 }] }, { expenses: [{ id: 'b', price: 1e12 }] }, { expenses: [{ id: 'b', price: '5' }] },
    { event_date: '2026-02-31' }, { event_date: 'nope' }, { name: '' }, { name: 'a\0' }, { grams: 1.5 }, { version: '0' }, { expenses: {} },
    { participants: [{ id: '"><img src=x onerror=alert(1)>' }] }, { participants: [null] },
    { participants: Array.from({ length: 501 }, (_, i) => ({ id: 'm' + i })) },
  ];
  for (const c of cases) {
    const r = await save('bad', c);
    assert.equal(r.status, 400, JSON.stringify(c).slice(0, 80));
    assert.deepEqual(Object.keys(r.data).sort(), ['error', 'field']);
  }
  const broken = await call('PUT', '/api/asados/bad', '{');
  assert.deepEqual(broken, { status: 400, data: { error: 'bad_request' } });
  assert.deepEqual(await create('bad'), { status: 409, data: { error: 'duplicate' } });
  assert.equal((await call('GET', '/api/asados/bad')).data.version, 0);
});
