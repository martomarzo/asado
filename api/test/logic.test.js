import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const L = createRequire(import.meta.url)('../../web/logic.js');

const person = (id, o = {}) => ({ id, personId: null, nombre: id, comeCarne: true, saldado: 0, soyYo: false, ...o });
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
  assert.equal(s.falta, 85 + 85 + 34);
  assert.equal(s.sobra, 204 - 201);
});

test('someone who paid stays credited for that amount only', () => {
  const st = { personas: [person('a', { saldado: 1000 }), person('b', { saldado: 1000 })], gastos: [spend('x', 2000)] };
  assert.equal(L.split(st).listo, true);
  st.gastos.push(spend('y', 20000));
  const s = L.split(st);
  assert.equal(s.listo, false);
  assert.equal(s.falta, 20000);
  assert.equal(s.cobrado, 2000);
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

test('money fronted by a guest is given back', () => {
  const s = L.split({ personas: [person('a'), person('b')], gastos: [spend('x', 1000, { paidBy: 'a' })] });
  assert.equal(s.people.a.balance, -500);
  assert.equal(s.devolver, 500);
});

test('old "paid" marks become the amount due then', () => {
  const st = L.upgradePayments({ personas: [person('a', { pagado: true, saldado: null }), person('b', { pagado: false, saldado: null })], gastos: [spend('x', 1000)] });
  assert.equal(st.personas[0].saldado, 500);
  assert.equal(st.personas[1].saldado, 0);
});

test('the counter creates people and never removes anyone who matters', () => {
  const st = { personas: [], gastos: [] };
  assert.equal(L.setCount(st, 12), 0);
  assert.equal(st.personas.length, 12);
  assert.equal(new Set(st.personas.map((p) => p.id)).size, 12);
  assert.equal(L.kilos(st, 400), 4.8);
  st.personas[11].nombre = 'Ana';
  st.personas[10].saldado = 5;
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
  const theirs = doc([person('a', { saldado: 9 }), person('c'), person('e')], [spend('x', 20, { paidBy: '' })], { name: 'B', grams: 400 });
  const m = L.merge(base, mine, theirs);
  assert.deepEqual(m.personas.map((p) => p.id), ['a', 'e', 'd']);   // b deleted there, c deleted here
  assert.equal(m.personas[0].nombre, 'Ana');
  assert.equal(m.personas[0].saldado, 9);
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
  assert.match(L.billText('Juan', meta, 1500, url), /te toca pagar \$1\.500\./);
  assert.match(L.billText('Juan', meta, -1500, url), /te tengo que devolver \$1\.500\./);
  assert.match(L.billText('Juan', meta, 0, url), /estás a mano\./);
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
