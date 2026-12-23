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

  function kilos(state, grams) {
    return state.personas.filter((p) => p.comeCarne).length * (grams || 0) / 1000;
  }
  function fmtKg(k) { return k.toLocaleString('es-AR', { maximumFractionDigits: 2 }) + ' kg'; }

  // Round UP to whole pesos (17.82 -> 18); the epsilon absorbs float noise.
  function roundUp(n) { return Math.ceil(n - 1e-6); }

  // Everyone splits the non-meat total; meat-eaters also split the meat. Whoever
  // fronted an expense is credited for it, and expenses with nobody assigned were
  // paid by the host ("Soy yo"). `balance` is what is still open with each person:
  // positive = they owe the host, negative = the host owes them.
  function split(state) {
    const price = (g) => Number(g.precio) || 0;
    const host = state.personas.find((p) => p.soyYo) || null;
    const ids = new Set(state.personas.map((p) => p.id));
    const total = state.gastos.reduce((s, g) => s + price(g), 0);
    const carne = state.gastos.filter((g) => g.esCarne).reduce((s, g) => s + price(g), 0);
    const n = state.personas.length;
    const nCarne = state.personas.filter((p) => p.comeCarne).length;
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
      const share = base + (p.comeCarne ? extra : 0);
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
    return { id: uid(), personId: null, nombre, comeCarne: true, saldado: 0, soyYo: false };
  }

  // Lowering only removes unnamed people that nothing depends on, last first.
  // Returns how many it could not remove.
  function setCount(state, n) {
    n = Math.max(0, Math.min(200, Math.floor(n) || 0));
    while (state.personas.length < n) state.personas.push(newPersona(state.personas));
    while (state.personas.length > n) {
      const payers = new Set(state.gastos.map((g) => g.paidBy));
      let i = state.personas.length - 1;
      while (i >= 0) {
        const p = state.personas[i];
        if (isUnnamed(p) && !p.soyYo && !p.saldado && !payers.has(p.id)) break;
        i--;
      }
      if (i < 0) break;
      state.personas.splice(i, 1);
    }
    return state.personas.length - n;
  }

  // One more / one fewer person without meat; prefers people not named yet.
  function shiftNoMeat(state, delta) {
    const from = delta > 0;
    const pool = state.personas.filter((p) => p.comeCarne === from).reverse();
    const p = pool.find(isUnnamed) || pool[0];
    if (p) p.comeCarne = !from;
    return !!p;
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
    upgradePayments, isUnnamed, newPersona, setCount, shiftNoMeat, merge,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Asado = api;
})(globalThis);
