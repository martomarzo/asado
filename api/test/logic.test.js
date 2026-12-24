import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const L = createRequire(import.meta.url)('../../web/logic.js');

const person = (id, o = {}) => ({ id, personId: null, nombre: id, comeCarne: true, soyYo: false, ...o });
const spend = (id, precio, o = {}) => ({ id, nombre: id, precio, esCarne: false, paidBy: '', ...o });

test('prices are read the way Argentines type them', () => {
  for (const [typed, value] of [['45.000', 45000], ['45000', 45000], ['$ 1.234.567,5', 1234567.5], ['45,50', 45.5],
    ['45.5', 45.5], ['1.500', 1500], ['', ''], ['0', 0]]) assert.equal(L.parsePrice(typed), value, typed);
  for (const bad of ['abc', '-5', '4.50.0', '1,2,3', '1e5', '99999999999']) assert.equal(L.parsePrice(bad), null, bad);
  for (const n of [45000, 45.5, 1234567.05, 7]) assert.equal(L.parsePrice(L.priceInput(n)), n);
});

test('only meat-eaters pay for meat, rounding up', () => {
  const s = L.split({ personas: [person('a'), person('b'), person('c', { comeCarne: false })], gastos: [spend('x', 100), spend('m', 101, { esCarne: true })] });
  assert.equal(s.people.a.share, 34 + 51);
  assert.equal(s.people.c.share, 34);
  assert.equal(s.falta, 85 + 85 + 34, 'the rounding goes to whoever fronted the money');
  assert.equal(s.sobra, 204 - 201);
});

// What everybody ends up paying, by name: "ana>juan 500".
const moves = (s) => s.transfers.map((t) => `${t.from}>${t.to} ${t.amount}`);

test('whoever paid more than the host is paid by everybody, the host too', () => {
  const st = { personas: [person('yo', { soyYo: true }), person('juan'), person('ana'), person('leo')], gastos: [spend('carne', 9000, { paidBy: 'juan' }), spend('pan', 1000)], pagos: [] };
  const s = L.split(st);
  assert.deepEqual(moves(s), ['yo>juan 1500', 'ana>juan 2500', 'leo>juan 2500']);
  assert.deepEqual([s.people.yo.balance, s.people.juan.balance], [1500, -6500]);
});

test('with two people owed, the one who put the most goes first', () => {
  const st = { personas: [person('yo', { soyYo: true }), person('juan'), person('ana'), person('leo')], gastos: [spend('a', 3000), spend('b', 5000, { paidBy: 'juan' })], pagos: [] };
  assert.deepEqual(moves(L.split(st)), ['ana>juan 2000', 'leo>juan 1000', 'leo>yo 1000']);
});

test('marking a payment never changes who the others pay', () => {
  const st = { personas: [person('yo', { soyYo: true }), ...['a', 'b', 'c', 'd', 'e'].map((x) => person(x))], gastos: [spend('x', 7001), spend('y', 6400.5, { paidBy: 'b' }), spend('z', 900, { paidBy: 'd' })], pagos: [] };
  const all = moves(L.split(st));
  assert.ok(all.length >= 4);
  for (const first of L.split(st).transfers) {
    const now = { ...st, pagos: [] };
    L.addPago(now, first.from, first.to, first.amount);
    assert.deepEqual(moves(L.split(now)), all.filter((m) => m !== `${first.from}>${first.to} ${first.amount}`));
  }
  for (const t of L.split(st).transfers) L.addPago(st, t.from, t.to, t.amount);
  assert.equal(L.split(st).listo, true);
});

test('balances always add up to zero and nobody is paid too much', () => {
  let seed = 7;
  const rnd = (n) => { seed = (seed * 16807) % 2147483647; return seed % n; };
  for (let i = 0; i < 400; i++) {
    const personas = Array.from({ length: 1 + rnd(9) }, (_, k) => person('p' + k, { soyYo: k === 0 && i % 5 > 0, comeCarne: rnd(4) > 0, rsvp: rnd(6) ? null : 'no', plus: rnd(5) ? 0 : 2 }));
    const gastos = Array.from({ length: rnd(6) }, (_, k) => spend('g' + k, rnd(9000000) / 100, { esCarne: !!rnd(2), paidBy: rnd(3) ? 'p' + rnd(personas.length) : '' }));
    const s = L.split({ personas, gastos, pagos: [] });
    if (!s.n || s.carneSinDueno) continue;
    const open = Object.values(s.people).map((x) => x.balance);
    assert.ok(Math.abs(open.reduce((a, b) => a + b, 0)) < 0.02, 'zero in case ' + i);
    for (const [id, x] of Object.entries(s.people)) {
      const net = s.transfers.reduce((t, m) => t + (m.from === id ? m.amount : 0) - (m.to === id ? m.amount : 0), 0);
      assert.ok(Math.abs(net - x.balance) < 0.02, `case ${i}, ${id}`);
    }
  }
});

test('someone who paid stays credited for that amount only', () => {
  const st = { personas: [person('yo', { soyYo: true }), person('a')], gastos: [spend('x', 2000)], pagos: [] };
  L.addPago(st, 'a', 'yo', 1000);
  assert.equal(L.split(st).listo, true);
  st.gastos.push(spend('y', 20000));
  const s = L.split(st);
  assert.equal(s.listo, false);
  assert.deepEqual(moves(s), ['a>yo 10000']);
  assert.equal(s.pagado, 1000);
});

test('meat nobody eats is reported instead of vanishing', () => {
  const s = L.split({ personas: [person('a', { comeCarne: false })], gastos: [spend('m', 30000, { esCarne: true })] });
  assert.equal(s.carneSinDueno, 30000);
  assert.equal(s.listo, false);
});

test('the host is never asked to pay themselves', () => {
  const s = L.split({ personas: [person('yo', { soyYo: true }), person('b')], gastos: [spend('x', 1000)] });
  assert.equal(s.falta, 500);
  assert.equal(s.nFalta, 1);
  assert.equal(s.people.yo.put, 1000);
});

test('an old asado without a host still owes whoever fronted money', () => {
  const s = L.split({ personas: [person('a'), person('b')], gastos: [spend('x', 1000, { paidBy: 'a' }), spend('y', 200)] });
  assert.equal(s.people.a.balance, -400);
  assert.deepEqual(moves(s), ['b>a 400', 'b> 200']);
});

test('what was settled with the host before becomes payments', () => {
  const st = L.upgradePayments({ personas: [person('yo', { soyYo: true, saldado: 0 }), person('a', { pagado: true, saldado: null }), person('b', { pagado: false, saldado: null }), person('c', { saldado: -50 })], gastos: [spend('x', 1000)] });
  assert.deepEqual(st.pagos, [{ id: 'a>yo', from: 'a', to: 'yo', monto: 250 }, { id: 'yo>c', from: 'yo', to: 'c', monto: 50 }]);
  assert.ok(!('saldado' in st.personas[1]));
  assert.deepEqual(L.upgradePayments(structuredClone(st)), st, 'only once');
  // Everybody was settled, with the rounding left to the host: it stays settled.
  const old = L.upgradePayments({ personas: [person('yo', { soyYo: true, saldado: 0 }), person('a', { saldado: -66 }), person('b', { saldado: 34 })], gastos: [spend('x', 100, { paidBy: 'a' })] });
  const s = L.split(old);
  assert.equal(s.people.a.balance, 0);
});

const ME = { id: 'r-me', name: 'Martin Marzorati', comeCarne: true };
test('the organizer is in every asado, once, and always the same person', () => {
  const st = { personas: [], gastos: [], pagos: [] };
  assert.equal(L.ensureHost(st, ME, 'yo-1'), true);
  assert.deepEqual(st.personas.map((p) => [p.id, p.nombre, p.personId, p.soyYo]), [['yo-1', 'Martin Marzorati', 'r-me', true]]);
  assert.equal(L.ensureHost(st, ME, 'yo-1'), false, 'nothing left to change');
  L.setCount(st, 1);
  assert.equal(L.setCount(st, 0), 1, 'the counter never removes them');

  const places = { personas: [person('a', { nombre: 'Persona 1' }), person('b', { nombre: 'Ana' }), person('c', { nombre: 'Persona 2' })], gastos: [], pagos: [] };
  L.ensureHost(places, ME, 'x');
  assert.deepEqual([places.personas.length, places.personas[0].id], [3, 'a'], 'takes a place without a name');

  const short = { personas: [person('b', { nombre: 'Ana' }), person('a', { nombre: 'Martin', soyYo: true, rsvp: 'no' })], gastos: [spend('x', 5)], pagos: [] };
  L.ensureHost(short, ME, 'x');
  assert.deepEqual([short.personas.length, short.personas[1].nombre, short.personas[1].rsvp, short.gastos[0].paidBy], [2, 'Martin Marzorati', null, '']);
});

test('if someone else was marked as the organizer, what they paid stays theirs', () => {
  const st = { personas: [person('j', { nombre: 'Juan', soyYo: true }), person('a')], gastos: [spend('x', 900)], pagos: [{ id: 'a>j', from: 'a', to: 'j', monto: 100 }] };
  L.ensureHost(st, ME, 'yo-1');
  assert.deepEqual(st.personas.map((p) => [p.id, p.soyYo]), [['yo-1', true], ['j', false], ['a', false]]);
  assert.equal(st.gastos[0].paidBy, 'j');
  assert.deepEqual(moves(L.split(st)), ['yo-1>j 300', 'a>j 200']);
});

test('the counter creates people and never removes anyone who matters', () => {
  const st = { personas: [], gastos: [] };
  assert.equal(L.setCount(st, 12), 0);
  assert.equal(st.personas.length, 12);
  assert.equal(new Set(st.personas.map((p) => p.id)).size, 12);
  assert.equal(L.kilos(st, 400), 4.8);
  st.personas[11].nombre = 'Ana';
  st.pagos = [{ id: 'x', from: st.personas[10].id, to: '', monto: 5 }];
  st.gastos.push(spend('x', 1, { paidBy: st.personas[9].id }));
  assert.equal(L.setCount(st, 2), 1);
  assert.deepEqual(st.personas.map((p) => p.nombre), ['Persona 10', 'Persona 11', 'Ana']);
  L.setCount(st, 4);
  assert.equal(st.personas[3].nombre, 'Persona 1');
  L.shiftNoMeat(st, 1);
  assert.equal(st.personas[3].comeCarne, false);
});

test('two devices: both sets of changes survive', () => {
  const doc = (personas, gastos = [], meta = { name: 'A', grams: 400 }) => ({ personas, gastos, meta });
  const base = doc([person('a'), person('b'), person('c')], [spend('x', 10, { paidBy: 'b' })]);
  const mine = doc([person('a', { nombre: 'Ana' }), person('b'), person('d')], [spend('x', 10, { paidBy: 'b' })], { name: 'A', grams: 500 });
  const theirs = doc([person('a', { rsvp: 'yes' }), person('c'), person('e')], [spend('x', 20, { paidBy: '' })], { name: 'B', grams: 400 });
  const m = L.merge(base, mine, theirs);
  assert.deepEqual(m.personas.map((p) => p.id), ['a', 'e', 'd']);   // b deleted there, c deleted here
  assert.equal(m.personas[0].nombre, 'Ana');
  assert.equal(m.personas[0].rsvp, 'yes');
  assert.equal(m.gastos[0].precio, 20);
  assert.deepEqual(m.meta, { name: 'B', grams: 500 });
  const edited = L.merge(base, doc([person('a'), person('b', { nombre: 'Beto' }), person('c')]), doc([person('a'), person('c')]));
  assert.ok(edited.personas.some((p) => p.nombre === 'Beto'), 'an edited person is not lost to a deletion');
});

test('merging keeps placeholder names apart and one host', () => {
  const base = { personas: [], gastos: [], meta: {} };
  const m = L.merge(base, { ...base, personas: [person('a', { nombre: 'Persona 1', soyYo: true })] }, { ...base, personas: [person('b', { nombre: 'Persona 1', soyYo: true })] });
  assert.equal(new Set(m.personas.map((p) => p.nombre)).size, 2);
  assert.equal(m.personas.filter((p) => p.soyYo).length, 1);
});

test('two devices: payments are merged, and dropped with their person', () => {
  const pago = (from, to, monto) => ({ id: from + '>' + to, from, to, monto });
  const doc = (ids, pagos) => ({ personas: ids.map((x) => person(x)), gastos: [], pagos, meta: {} });
  const m = L.merge(doc(['a', 'b', 'c'], []), doc(['a', 'b', 'c'], [pago('a', 'b', 5), pago('c', 'b', 5)]), doc(['a', 'b'], [pago('a', 'b', 5)]));
  assert.deepEqual(m.pagos, [pago('a', 'b', 5)]);
});

test('text is escaped for every HTML context used', () => {
  assert.equal(/[<>"'`]/.test(L.esc(`<img src=x onerror="a('b')">\``)), false);
});

test('"No voy" leaves the kilos and the split but keeps what they put in', () => {
  const state = { personas: [person('a', { soyYo: true }), person('b'), person('c', { rsvp: 'no' })], gastos: [spend('x', 1000), spend('m', 500, { esCarne: true, paidBy: 'c' })] };
  const s = L.split(state);
  assert.deepEqual([s.n, s.nCarne, s.people.b.balance, s.people.c.balance], [2, 2, 750, -500]);
  assert.equal(L.kilos(state, 500), 1);
});

test('the headcount counts who comes', () => {
  const state = { personas: [person('Juan', { rsvp: 'no' }), person('Caro')], gastos: [] };
  L.setCount(state, 3);
  assert.deepEqual(state.personas.map((p) => p.nombre), ['Juan', 'Caro', 'Persona 1', 'Persona 2']);
  assert.equal(L.setCount(state, 1), 0);
  assert.deepEqual(state.personas.map((p) => p.nombre), ['Juan', 'Caro']);
  assert.ok(L.shiftNoMeat(state, 1));
  assert.deepEqual(state.personas.map((p) => p.comeCarne), [true, false]);
});

test('phone numbers become what WhatsApp needs', () => {
  for (const [typed, value] of [['+54 9 11 2345-6789', '5491123456789'], ['+54 11 2345 6789', '5491123456789'], ['0034 612 34 56 78', '34612345678'],
    ['+34 (612) 345.678', '34612345678'], ['', ''], ['  ', '']]) assert.equal(L.parsePhone(typed), value, typed);
  for (const bad of ['612345678', '11 2345 6789', '+0123456789', '+34', 'hola', '+34612x45678']) assert.equal(L.parsePhone(bad), null, bad);
});

test('invite messages carry the link intact', () => {
  const meta = { name: 'Asado & vino', event_date: '2026-10-04' }, url = 'https://a.example/#' + 'ab'.repeat(16);
  const sent = new URL(L.waLink('34612345678', L.inviteText('Juan', meta, url)));
  assert.equal(sent.pathname, '/34612345678');
  assert.equal(sent.searchParams.get('text'), 'Hola Juan! Te invito a “Asado & vino”, el domingo 4 de octubre. Confirmá acá si venís y cargá lo que gastes:\n' + url);
  assert.match(L.billText('Juan', meta, { pay: [{ name: 'Ana', amount: 1500 }, { name: 'mí', amount: 200 }], get: [] }, url), /te toca pagar \$1\.500 a Ana y \$200 a mí\./);
  assert.match(L.billText('Juan', meta, { pay: [], get: [{ name: 'Ana', amount: 1000 }, { name: 'yo', amount: 500 }] }, url), /te tienen que pagar \$1\.500 \(Ana \$1\.000, yo \$500\)\./);
  assert.match(L.billText('Juan', meta, { pay: [], get: [] }, url), /estás a mano\./);
  const full = L.inviteText('Ana', { ...meta, event_time: '13:00', place: { name: 'Lo de Juan', address: 'Siempreviva 742' } }, url);
  assert.ok(full.startsWith('Hola Ana! Te invito a “Asado & vino”, el domingo 4 de octubre a las 13:00, en Lo de Juan (Siempreviva 742). Confirmá'), full);
});

test('whoever brings people counts and pays for all of them', () => {
  const s = { gastos: [spend('carne', 5000, { esCarne: true }), spend('pan', 600)], personas: [person('yo', { soyYo: true }), person('juan', { plus: 2, plusVeg: 1 }), person('leo', { comeCarne: false, plus: 1 }), person('mia', { rsvp: 'no', plus: 3 })] };
  const r = L.split(s);
  assert.deepEqual([r.n, r.nCarne, r.people.juan.share, r.people.leo.share, r.people.mia.share], [6, 4, 3 * 100 + 2 * 1250, 2 * 100 + 1250, 0]);
  assert.equal(L.kilos(s, 500), 2);
  assert.equal(Object.values(r.people).reduce((t, p) => t + p.share, 0), 5600);
});

test('people brought along take free places and give them back', () => {
  const s = { gastos: [], personas: [person('juan')] };
  L.setCount(s, 3);
  s.personas[2].comeCarne = false;
  L.setPlus(s, s.personas[0], 1);
  assert.deepEqual([L.headcount(s), s.personas.length, s.personas[1].comeCarne], [3, 2, false], 'the one without meat stays');
  L.setPlus(s, s.personas[0], 4);
  assert.deepEqual([L.headcount(s), s.personas.length], [5, 1]);
  L.setPlus(s, s.personas[0], 0);
  assert.deepEqual([L.headcount(s), s.personas.length], [3, 3]);
  L.setPlus(s, s.personas[0], 99);
  assert.equal(s.personas[0].plus, L.MAX_PLUS);
  assert.equal(L.setCount(s, 5), 6, 'lowering the count never removes them');
  while (L.shiftNoMeat(s, 1)); 
  assert.equal(L.split(s).nCarne, 0);
  while (L.shiftNoMeat(s, -1));
  assert.equal(L.split(s).nCarne, 11);
});

test('someone who joined is matched with likely saved people', () => {
  for (const [name, saved] of [['Juancho', 'Juan Pérez'], ['jose', 'José Gómez'], ['Pérez', 'Juan Perez'], ['Caro', 'Carolina Díaz']]) assert.ok(L.alike(name, saved), name);
  for (const [name, saved] of [['Leo', 'Juan Pérez'], ['', 'Juan'], ['Jo', 'José'], ['Persona 1', 'Juan']]) assert.equal(L.alike(name, saved), false, name);
});

test('asados are listed by date, closed ones apart at the end', () => {
  const a = (id, event_date, closed) => ({ id, event_date, closed });
  const list = [a('new', null), a('c1', '2026-01-10', true), a('feb', '2027-02-01', false), a('c2', '2026-05-10', true), a('jan', '2027-01-05', false), a('c0', null, true), a('old', null)];
  assert.deepEqual(L.sortAsados(list).map((x) => x.id), ['jan', 'feb', 'new', 'old', 'c2', 'c1', 'c0']);
  assert.equal(list[0].id, 'new', 'the original stays as it was');
});

test('the same person is recognised however the name is written', () => {
  for (const [a, b] of [['José  Pérez', 'jose perez'], [' ANA ', 'ana']]) assert.ok(L.sameName(a, b), a);
  assert.equal(L.sameName('Ana', 'Ana López'), false);
  const list = [{ id: 1, name: 'José' }, { id: 2, name: 'jose' }, { id: 3, name: 'Ana', phone: '549' }, { id: 4, name: 'Anita', phone: '549' }, { id: 5, name: 'Leo', phone: '' }, { id: 6, name: 'Mia', phone: '' }];
  assert.deepEqual([...L.repeated(list)].sort(), [1, 2, 3, 4]);
});
