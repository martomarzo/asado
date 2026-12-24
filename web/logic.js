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
    });
  }

  function kilos(state, grams) {
    return sum(state.personas, eaters) * (grams || 0) / 1000;
  }
  function fmtKg(k) { return k.toLocaleString('es-AR', { maximumFractionDigits: 2 }) + ' kg'; }

  // Round UP to whole pesos (17.82 -> 18); the epsilon absorbs float noise.
  function roundUp(n) { return Math.ceil(n - 1e-6); }

  // Everyone who comes splits the non-meat total; meat-eaters also split the meat. Whoever
  // fronted an expense is credited for it, and expenses with nobody assigned were
  // paid by the host ("Soy yo"). `balance` is what is still open with each person:
  // positive = they owe the host, negative = the host owes them.
  function split(state) {
    const price = (g) => Number(g.precio) || 0;
    const host = state.personas.find((p) => p.soyYo) || null;
    const ids = new Set(state.personas.map((p) => p.id));
    const total = state.gastos.reduce((s, g) => s + price(g), 0);
    const carne = state.gastos.filter((g) => g.esCarne).reduce((s, g) => s + price(g), 0);
    const n = headcount(state);
    const nCarne = sum(state.personas, eaters);
    const base = roundUp(n ? (total - carne) / n : 0);
    const extra = roundUp(nCarne ? carne / nCarne : 0);

    const put = {};
    state.gastos.forEach((g) => {
      const who = g.paidBy && ids.has(g.paidBy) ? g.paidBy : host && host.id;
      if (who) put[who] = (put[who] || 0) + price(g);
    });

    const out = {
      total, carne, resto: total - carne, n, nCarne, base, extra, hostId: host && host.id,
      people: {}, falta: 0, nFalta: 0, cobrado: 0, devolver: 0, nDevolver: 0, sobra: 0,
      // Meat was bought but nobody is marked as eating it: nobody would pay for it.
      carneSinDueno: n > 0 && carne > CENT && nCarne === 0 ? carne : 0,
    };
    let shares = 0;
    state.personas.forEach((p) => {
      const share = heads(p) * base + eaters(p) * extra;
      const paid = put[p.id] || 0;
      const settled = Number(p.saldado) || 0;
      const balance = Math.round((share - paid - settled) * 100) / 100;
      shares += share;
      out.people[p.id] = { share, put: paid, neto: share - paid, settled, balance };
      if (p.soyYo) return;
      if (balance > CENT) { out.falta += balance; out.nFalta++; }
      if (balance < -CENT) { out.devolver -= balance; out.nDevolver++; }
      if (settled > 0) out.cobrado += settled;
    });
    out.sobra = n && !out.carneSinDueno ? Math.max(0, shares - total) : 0;
    out.listo = n > 0 && total > 0 && !out.carneSinDueno && !out.nFalta && !out.nDevolver;
    return out;
  }

  // Older asados only stored "paid: yes/no". Read that as "paid what was due".
  function upgradePayments(state) {
    const s = split({ ...state, personas: state.personas.map((p) => ({ ...p, saldado: 0 })) });
    state.personas.forEach((p) => {
      if (p.saldado == null) p.saldado = p.pagado ? s.people[p.id].neto : 0;
      delete p.pagado;
    });
    return state;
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
    return { id: uid(), personId: null, nombre, comeCarne: true, saldado: 0, soyYo: false, rsvp: null, plus: 0, plusVeg: 0, plusPlaces: 0 };
  }

  // Unnamed places nothing depends on, last first.
  function freePlaces(state) {
    const payers = new Set(state.gastos.map((g) => g.paidBy));
    return state.personas.filter((p) => isUnnamed(p) && p.rsvp !== 'no' && !p.soyYo && !p.saldado && !p.plus && !payers.has(p.id)).reverse();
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
  function inviteText(name, meta, url) {
    return (name ? 'Hola ' + name + '! ' : 'Hola! ') + 'Te invito a “' + meta.name + '”' + (meta.event_date ? ', el ' + longDate(meta.event_date) : '')
      + '. Confirmá acá si venís y cargá lo que gastes:\n' + url;
  }
  function billText(name, meta, balance, url, count) {
    return 'Hola ' + name + '! Ya está la cuenta de “' + meta.name + '”' + (count > 1 ? ' (son ' + count + ')' : '') + ': '
      + (balance > CENT ? 'te toca pagar ' + fmt(balance) : balance < -CENT ? 'te tengo que devolver ' + fmt(-balance) : 'estás a mano')
      + '. El detalle:\n' + url;
  }

  // The list of asados: open ones first, soonest date on top; then closed ones, latest on
  // top. Without a date they go last in their group, in the order they came.
  function sortAsados(list) {
    const when = (a, b) => (a.event_date === b.event_date ? 0 : !a.event_date ? 1 : !b.event_date ? -1
      : (a.event_date < b.event_date ? -1 : 1) * (a.closed ? -1 : 1));
    return [...list].sort((a, b) => !!a.closed - !!b.closed || when(a, b));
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
    return { gastos, personas, meta: mergeFields(base.meta, mine.meta, theirs.meta) };
  }

  const api = {
    CENT, DEFAULT_GRAMS, uid, esc, parsePrice, priceInput, fmt, fmtKg, kilos, split,
    going, heads, headcount, setPlus, MAX_PLUS, fromRows, parsePhone, waLink, longDate, inviteText, billText, upgradePayments, isUnnamed, newPersona, setCount, shiftNoMeat, sortAsados, alike, merge,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Asado = api;
})(globalThis);
