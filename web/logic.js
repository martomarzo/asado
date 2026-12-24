// Pure rules of the app: money, headcount and merging. No DOM and no network, so
// `npm test` in api/ can check them. Loaded as a plain script (window.Asado) so the
// page also opens straight from a file.
(function (root) {
  'use strict';

  const CENT = 0.005;
  const DEFAULT_GRAMS = 400;

  function uid() {
    const bytes = new Uint8Array(9);
    root.crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => (b % 36).toString(36)).join('') + Date.now().toString(36);
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"'`]/g, (c) => '&#' + c.charCodeAt(0) + ';');
  }

  // Argentine money as people type it: "45.000" is forty-five thousand and
  // "45,50" has cents. A lone dot not followed by three digits ("45.5") is read as
  // a decimal point. Returns '' for empty and null for anything unreadable.
  function parsePrice(raw) {
    const s = String(raw == null ? '' : raw).replace(/[\s$]/g, '');
    if (!s) return '';
    let n = null;
    if (/^\d+(,\d{1,2})?$/.test(s) || /^\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(s)) {
      n = Number(s.replace(/\./g, '').replace(',', '.'));
    } else if (/^\d+\.\d{1,2}$/.test(s)) {
      n = Number(s);
    }
    return n === null || n > 9999999999 ? null : n;
  }

  function fmt(n) {
    const v = Math.round((n || 0) * 100) / 100;
    const cents = Math.abs(v - Math.round(v)) >= CENT ? 2 : 0;
    return '$' + v.toLocaleString('es-AR', { minimumFractionDigits: cents, maximumFractionDigits: cents, useGrouping: 'always' });
  }
  // The same number without "$", for filling the price box again.
  function priceInput(n) { return n === '' || n == null ? '' : fmt(Number(n)).slice(1); }

  // Whoever answered "No voy" leaves the headcount, the kilos and the split. No answer
  // yet counts as coming.
  const going = (state) => state.personas.filter((p) => p.rsvp !== 'no');
  // A person can bring others (`plus`, of whom `plusVeg` don't eat meat). They have no name
  // or bill of their own: whoever brings them counts and pays for all.
  const MAX_PLUS = 10;
  const heads = (p) => (p.rsvp === 'no' ? 0 : 1 + (p.plus || 0));
  const eaters = (p) => (p.rsvp === 'no' ? 0 : (p.comeCarne ? 1 : 0) + (p.plus || 0) - (p.plusVeg || 0));
  const sum = (list, of) => list.reduce((n, x) => n + of(x), 0);
  const headcount = (state) => sum(state.personas, heads);

  // An asado as the server stores it -> the state these rules work with.
  function fromRows(a) {
    return upgradePayments({
      gastos: a.expenses.map((e) => ({
        id: e.id, nombre: e.description, precio: e.price, esCarne: e.es_carne, paidBy: e.paid_by || '',
      })),
      personas: a.participants.map((p) => ({
        id: p.id, personId: p.person_id, nombre: p.name, comeCarne: p.come_carne,
        pagado: p.pagado, saldado: p.paid_amount, soyYo: p.is_host, rsvp: p.rsvp || null,
        plus: p.plus || 0, plusVeg: p.plus_veg || 0, plusPlaces: p.plus_places || 0,
      })),
      pagos: (a.payments || []).map((m) => ({ id: m.from_id + '>' + m.to_id, from: m.from_id, to: m.to_id, monto: m.amount })),
    });
  }

  function kilos(state, grams) {
    return sum(state.personas, eaters) * (grams || 0) / 1000;
  }
  function fmtKg(k) { return k.toLocaleString('es-AR', { maximumFractionDigits: 2 }) + ' kg'; }

  // Round UP to whole pesos (17.82 -> 18); the epsilon absorbs float noise.
  function roundUp(n) { return Math.ceil(n - 1e-6); }

  const cents = (n) => Math.round(n * 100) / 100;

  // Everyone who comes splits the non-meat total; meat-eaters also split the meat. Whoever
  // fronted an expense is credited for it; expenses with nobody assigned were paid by the
  // organizer (`soyYo`, or '' in old asados that didn't say who it was).
  // `balance` is what is still open with each person: positive = they owe, negative = they are
  // owed. They always add up to zero, and `transfers` says who pays whom to get there: those
  // who are owed are paid directly, whoever put in the most first.
  function split(state) {
    const price = (g) => Number(g.precio) || 0;
    const host = state.personas.find((p) => p.soyYo) || null;
    const org = host ? host.id : '';
    const ids = new Set(state.personas.map((p) => p.id));
    const who = (id) => (id && ids.has(id) ? id : org);
    const total = state.gastos.reduce((s, g) => s + price(g), 0);
    const carne = state.gastos.filter((g) => g.esCarne).reduce((s, g) => s + price(g), 0);
    const n = headcount(state);
    const nCarne = sum(state.personas, eaters);
    const base = roundUp(n ? (total - carne) / n : 0);
    const extra = roundUp(nCarne ? carne / nCarne : 0);
    // Meat was bought but nobody is marked as eating it: nobody would pay for it.
    const carneSinDueno = n > 0 && carne > CENT && nCarne === 0 ? carne : 0;

    const parties = state.personas.map((p) => ({ id: p.id, share: heads(p) * base + eaters(p) * extra, put: 0, settled: 0 }));
    if (!host) parties.push({ id: '', share: 0, put: 0, settled: 0 });
    const by = new Map(parties.map((x) => [x.id, x]));
    state.gastos.forEach((g) => { by.get(who(g.paidBy)).put += price(g); });
    (state.pagos || []).forEach((m) => { by.get(who(m.from)).settled += m.monto; by.get(who(m.to)).settled -= m.monto; });

    // Shares round up, so together they are a few pesos over: that goes to whoever put the most.
    const ranked = [...parties].sort((a, b) => b.put - a.put || (b.id === org) - (a.id === org));
    const sobra = n && !carneSinDueno ? cents(Math.max(0, sum(parties, (x) => x.share) - total)) : 0;
    if (sobra) ranked[0].share -= sobra;

    const people = {};
    parties.forEach((x) => {
      const neto = cents(x.share - x.put);
      people[x.id] = { share: cents(x.share), put: x.put, neto, settled: cents(x.settled), balance: cents(neto - x.settled), pay: [], get: [] };
    });
    // The order never depends on what was already paid, so marking one payment as done
    // doesn't change who the others have to pay.
    const transfers = [];
    const owed = ranked.map((x) => ({ id: x.id, left: -people[x.id].balance })).filter((x) => x.left > CENT);
    parties.forEach((x) => {
      let left = people[x.id].balance;
      while (left > CENT && owed.length) {
        const amount = cents(Math.min(left, owed[0].left));
        transfers.push({ from: x.id, to: owed[0].id, amount });
        people[x.id].pay.push({ id: owed[0].id, amount });
        people[owed[0].id].get.push({ id: x.id, amount });
        left = cents(left - amount);
        owed[0].left = cents(owed[0].left - amount);
        if (owed[0].left <= CENT) owed.shift();
      }
    });
    return {
      total, carne, resto: total - carne, n, nCarne, base, extra, hostId: host && host.id, topId: ranked.length ? ranked[0].id : '',
      people, transfers, sobra, carneSinDueno,
      falta: cents(sum(transfers, (t) => t.amount)), nFalta: transfers.length, pagado: cents(sum(state.pagos || [], (m) => m.monto)),
      listo: n > 0 && total > 0 && !carneSinDueno && !transfers.length,
    };
  }

  // Money that already changed hands, one record per pair ({ id, from, to, monto }).
  function addPago(state, from, to, monto) {
    monto = cents(monto);
    if (Math.abs(monto) <= CENT || from === to) return;
    if (monto < 0) { [from, to] = [to, from]; monto = -monto; }
    const id = from + '>' + to;
    const same = state.pagos.find((m) => m.id === id);
    if (same) same.monto = cents(same.monto + monto); else state.pagos.push({ id, from, to, monto });
  }

  // Before payments between people, each person had one amount settled with the host
  // (`saldado`) and, before that, only "paid: yes/no", read as "paid what was due".
  function upgradePayments(state) {
    state.pagos = state.pagos || [];
    const s = split({ ...state, pagos: [] });
    state.personas.forEach((p) => {
      const due = s.people[p.id].neto;
      let paid = p.saldado == null ? (p.pagado ? due : 0) : p.saldado;
      // Settled in full back then, when the rounding stayed with the host.
      if (p.id === s.topId && paid && Math.abs(paid - due - s.sobra) <= CENT) paid = due;
      if (!p.soyYo) addPago(state, p.id, s.hostId || '', paid);
      delete p.saldado; delete p.pagado;
    });
    return state;
  }

  // ---- The organizer ----
  // Every open asado has them, always coming. `me` is their saved entry: { id, name, comeCarne };
  // without an id (no server) whoever is marked stays. Returns whether anything changed.
  // `spareId` makes two devices that add them at once add the same one.
  function ensureHost(state, me, spareId) {
    const was = state.personas.find((p) => p.soyYo);
    if (!me.id && was) return false;
    const before = JSON.stringify(state), full = me.name.trim().toLowerCase();
    let p = state.personas.find((x) => me.id && x.personId === me.id)
      || (was && (isUnnamed(was) || was.nombre === 'Yo' || alike(was.nombre, me.name)) ? was : null)
      || state.personas.find((x) => !x.personId && x.nombre.trim().toLowerCase() === full);
    if (!p) {
      p = freePlaces(state).pop();
      if (p) state.personas.splice(state.personas.indexOf(p), 1);
      else p = { ...newPersona(state.personas, me.name), id: spareId || uid(), comeCarne: me.comeCarne !== false };
      state.personas.unshift(p);
    }
    // What counted as the organizer's stays with whoever that was until now.
    const owner = was ? was.id : p.id;
    if (owner !== p.id) state.gastos.forEach((g) => { if (!g.paidBy) g.paidBy = owner; });
    const old = state.pagos || [];
    state.pagos = [];
    old.forEach((m) => addPago(state, m.from || owner, m.to || owner, m.monto));
    state.personas.forEach((x) => { x.soyYo = x === p; });
    p.personId = me.id || null;
    p.nombre = me.name;
    if (p.rsvp === 'no') p.rsvp = null;
    return JSON.stringify(state) !== before;
  }

  // ---- Headcount ----
  // People created by the counter are called "Persona 5" until someone names them.
  const isUnnamed = (p) => /^(Persona \d+)?$/.test((p.nombre || '').trim());

  function newPersona(personas, nombre) {
    if (!nombre) {
      const used = new Set(personas.map((p) => p.nombre));
      let i = 1;
      while (used.has('Persona ' + i)) i++;
      nombre = 'Persona ' + i;
    }
    return { id: uid(), personId: null, nombre, comeCarne: true, soyYo: false, rsvp: null, plus: 0, plusVeg: 0, plusPlaces: 0 };
  }

  // Unnamed places nothing depends on, last first.
  function freePlaces(state) {
    const payers = new Set([...state.gastos.map((g) => g.paidBy), ...(state.pagos || []).flatMap((m) => [m.from, m.to])]);
    return state.personas.filter((p) => isUnnamed(p) && p.rsvp !== 'no' && !p.soyYo && !p.plus && !payers.has(p.id)).reverse();
  }

  // How many someone brings. Each one takes an unnamed place if there is one, so the total
  // stays; `plusPlaces` remembers how many were taken, to give them back when lowered.
  function setPlus(state, p, n) {
    n = Math.max(0, Math.min(MAX_PLUS, Math.floor(n) || 0));
    let taken = p.plusPlaces || 0;
    for (let i = p.plus || 0; i < n; i++) {
      const free = freePlaces(state).filter((x) => x !== p);
      const place = free.find((x) => x.comeCarne) || free[0];
      if (!place) break;
      state.personas.splice(state.personas.indexOf(place), 1);
      taken++;
    }
    for (; taken > n; taken--) state.personas.push(newPersona(state.personas));
    p.plus = n;
    p.plusVeg = Math.min(p.plusVeg || 0, n);
    p.plusPlaces = taken;
  }

  // Lowering only removes unnamed people that nothing depends on, last first.
  // Returns how many it could not remove.
  function setCount(state, n) {
    n = Math.max(0, Math.min(200, Math.floor(n) || 0));
    while (headcount(state) < n) state.personas.push(newPersona(state.personas));
    while (headcount(state) > n) {
      const [place] = freePlaces(state);
      if (!place) break;
      state.personas.splice(state.personas.indexOf(place), 1);
    }
    return headcount(state) - n;
  }

  // One more / one fewer person without meat; prefers people not named yet.
  function shiftNoMeat(state, delta) {
    const from = delta > 0;
    const pool = going(state).filter((p) => p.comeCarne === from).reverse();
    const p = pool.find(isUnnamed) || pool[0];
    if (p) { p.comeCarne = !from; return true; }
    // Everybody on the list is done: go on with those they bring.
    const q = going(state).find((x) => (from ? (x.plus || 0) > (x.plusVeg || 0) : x.plusVeg > 0));
    if (q) q.plusVeg = (q.plusVeg || 0) + (from ? 1 : -1);
    return !!q;
  }

  // ---- Invites ----
  // A phone number as wa.me wants it: digits with the country code. Returns '' for empty
  // and null when the country code is missing or it can't be a number.
  function parsePhone(raw) {
    const s = String(raw == null ? '' : raw).replace(/[\s().\-\u00a0\u2010-\u2015\u202a-\u202e]/g, '').replace(/^00/, '+');
    if (!s) return '';
    if (!/^\+[1-9]\d{7,14}$/.test(s)) return null;
    // Argentine mobiles need a 9 after 54, which people often leave out.
    return s.slice(1).replace(/^54(?=[1-8]\d{9}$)/, '549');
  }
  // Without a number WhatsApp asks which chat to send it to.
  const waLink = (phone, text) => 'https://wa.me/' + (phone || '') + '?text=' + encodeURIComponent(text);

  // "domingo 4 de octubre"
  function longDate(iso) {
    if (!iso) return '';
    const [y, m, d] = iso.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).replace(',', '');
  }
  // "el domingo 4 de octubre a las 13:00"
  const whenText = (meta) => [meta.event_date && 'el ' + longDate(meta.event_date), meta.event_time && 'a las ' + meta.event_time].filter(Boolean).join(' ');
  const whereText = (place) => (place ? 'en ' + place.name + (place.address ? ' (' + place.address + ')' : '') : '');
  const mapLink = (address) => 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(address);
  function inviteText(name, meta, url) {
    return (name ? 'Hola ' + name + '! ' : 'Hola! ') + 'Te invito a “' + meta.name + '”' + [whenText(meta), whereText(meta.place)].filter(Boolean).map((t) => ', ' + t).join('')
      + '. Confirmá acá si venís y cargá lo que gastes:\n' + url;
  }
  // `moves`: { pay, get }, each a list of { name, amount }.
  function billText(name, meta, moves, url, count) {
    const { pay, get } = moves, list = (all) => all.join(', ').replace(/, ([^,]*)$/, ' y $1');
    return 'Hola ' + name + '! Ya está la cuenta de “' + meta.name + '”' + (count > 1 ? ' (son ' + count + ')' : '') + ': '
      + (pay.length ? 'te toca pagar ' + list(pay.map((m) => fmt(m.amount) + ' a ' + m.name))
        : get.length ? 'te tienen que pagar ' + fmt(sum(get, (m) => m.amount)) + ' (' + get.map((m) => m.name + ' ' + fmt(m.amount)).join(', ') + ')' : 'estás a mano')
      + '. El detalle:\n' + url;
  }

  // The list of asados: open ones first, soonest date on top; then closed ones, latest on
  // top. Without a date they go last in their group, in the order they came.
  function sortAsados(list) {
    const when = (a, b) => (a.event_date === b.event_date ? 0 : !a.event_date ? 1 : !b.event_date ? -1
      : (a.event_date < b.event_date ? -1 : 1) * (a.closed ? -1 : 1));
    return [...list].sort((a, b) => !!a.closed - !!b.closed || when(a, b));
  }

  // Names compared without minding accents, capitals or extra spaces.
  const plain = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim().replace(/\s+/g, ' ');
  const sameName = (a, b) => plain(a) === plain(b);

  // Saved people ({ id, name, phone }) that look saved twice: same name or same number.
  function repeated(list) {
    const seen = new Map(), out = new Set();
    list.forEach((r) => ['n' + plain(r.name), r.phone && 'p' + r.phone].filter(Boolean).forEach((k) => {
      if (seen.has(k)) { out.add(seen.get(k)); out.add(r.id); } else seen.set(k, r.id);
    }));
    return out;
  }

  // Is this saved person likely the one who wrote `name`? Any word in common, or one that
  // starts like it ("Juancho" / "Juan Pérez"), without minding accents.
  const words = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2);
  function alike(name, saved) {
    const theirs = words(saved);
    return words(name).some((a) => theirs.some((b) => a.startsWith(b) || b.startsWith(a)));
  }

  // ---- Merging two devices' edits ----
  const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  // Three-way merge of one record: a field I changed since `base` wins, otherwise theirs.
  function mergeFields(base, mine, theirs) {
    const out = { ...theirs };
    Object.keys(mine).forEach((k) => { if (!equal(mine[k], (base || {})[k])) out[k] = mine[k]; });
    return out;
  }
  function mergeList(base, mine, theirs) {
    const by = (list) => new Map(list.map((x) => [x.id, x]));
    const B = by(base), M = by(mine), T = by(theirs);
    const out = [];
    theirs.forEach((t) => {
      const m = M.get(t.id), b = B.get(t.id);
      if (m) out.push(mergeFields(b, m, t));
      else if (!b || !equal(b, t)) out.push(t);     // new there, or changed there after I deleted it
    });
    mine.forEach((m) => {
      if (T.has(m.id)) return;
      const b = B.get(m.id);
      if (!b || !equal(b, m)) out.push(m);          // new here, or changed here after they deleted it
    });
    return out;
  }
  function merge(base, mine, theirs) {
    const personas = mergeList(base.personas, mine.personas, theirs.personas);
    const ids = new Set(personas.map((p) => p.id));
    const gastos = mergeList(base.gastos, mine.gastos, theirs.gastos)
      .map((g) => (g.paidBy && !ids.has(g.paidBy) ? { ...g, paidBy: '' } : g));
    const pagos = mergeList(base.pagos || [], mine.pagos || [], theirs.pagos || [])
      .filter((m) => (!m.from || ids.has(m.from)) && (!m.to || ids.has(m.to)));
    // Both devices may have used the same "Persona N", or marked a different host.
    const names = new Set();
    let host = false;
    personas.forEach((p, i) => {
      if (isUnnamed(p) && names.has(p.nombre)) {
        personas[i] = p = { ...p, nombre: newPersona(personas).nombre };
      }
      names.add(p.nombre);
      if (p.soyYo && host) personas[i] = { ...p, soyYo: false };
      host = host || p.soyYo;
    });
    return { gastos, personas, pagos, meta: mergeFields(base.meta, mine.meta, theirs.meta) };
  }

  const api = {
    CENT, DEFAULT_GRAMS, uid, esc, parsePrice, priceInput, fmt, fmtKg, kilos, split,
    going, heads, headcount, setPlus, MAX_PLUS, fromRows, parsePhone, waLink, longDate, inviteText, mapLink, billText, upgradePayments, addPago, ensureHost, isUnnamed, newPersona, setCount, shiftNoMeat, sortAsados, plain, sameName, repeated, alike, merge,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Asado = api;
})(globalThis);
