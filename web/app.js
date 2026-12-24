// Screen, storage and syncing. The rules (money, headcount, merging) are in logic.js.
(function () {
  'use strict';
  const { esc, fmt, fmtKg } = window.Asado;
  const L = window.Asado;
  const $ = (id) => document.getElementById(id);

  // ---------------------------------------------------------------------------
  // Browser storage
  // ---------------------------------------------------------------------------
  const LOCAL_KEY = 'asado-v1';              // the asado of the no-server mode
  const CURRENT_KEY = 'asado-current';
  const LIST_KEY = 'asado-lista';
  const TAB_KEY = 'asado-tab';
  const PLACES_KEY = 'asado-lugares';
  const GRAMS_KEY = 'asado-kg-por-persona';  // starting value for new asados
  const CACHE = 'asado-cache-';

  const store = {
    get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); return true; } catch (e) { return false; } },
    del(k) { try { localStorage.removeItem(k); } catch (e) { /* nothing to do */ } },
    json(k) { try { return JSON.parse(this.get(k)); } catch (e) { return null; } },
    keys() { try { return Object.keys(localStorage); } catch (e) { return []; } },
  };
  const clone = (x) => JSON.parse(JSON.stringify(x));

  // ---------------------------------------------------------------------------
  // State
  // ---------------------------------------------------------------------------
  // An open asado:
  //   { id, version, meta: {name,event_date,grams}, state: {gastos,personas},
  //     base,    what the server had at `version` (the starting point for merges)
  //     dirty,   there are changes the server doesn't have yet
  //     rev }    counts edits, to notice changes made while a save is under way
  let mode = 'server';
  let doc = null;
  let asados = [];
  let roster = [];
  let places = store.json(PLACES_KEY) || [];
  let tab = 'gente';
  const API_VERSION = 2;       // the server this page needs; same number in api/app.js

  const defaultGrams = () => {
    const g = parseInt(store.get(GRAMS_KEY), 10);
    return g > 0 && g <= 5000 ? g : L.DEFAULT_GRAMS;
  };
  const persona = (id) => doc.state.personas.find((p) => p.id === id);
  const gasto = (id) => doc.state.gastos.find((g) => g.id === id);
  const label = (p) => (p.nombre || '').trim() || 'Sin nombre';
  const fullName = (r) => ((r.name || '') + ' ' + (r.last_name || '')).trim();
  // How someone is called in who-pays-whom. Old asados may not say who organized ('').
  const nameOf = (id, me = 'Vos') => { const p = persona(id); return !p || p.soyYo ? me : label(p); };
  const placeOf = (d) => places.find((x) => x.id === d.meta.place_id) || null;
  const plusTag = (p) => (p.plus ? ' +' + p.plus : '');
  const plural = (n, word) => n + ' ' + word + (n === 1 ? '' : 's');

  // ---------------------------------------------------------------------------
  // Server
  // ---------------------------------------------------------------------------
  class ApiError extends Error {
    constructor(status, data) { super('HTTP ' + status); this.status = status; this.data = data || {}; }
    get offline() { return this.status === 0 || this.status >= 500; }
  }

  async function api(method, path, body, extra) {
    let res;
    try {
      res = await fetch(path, {
        method, credentials: 'same-origin', cache: 'no-store',
        headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body), ...extra,
      });
    } catch (e) { throw new ApiError(0); }
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      if (res.status === 401 && path !== '/api/login') showLogin('La sesión venció. Entrá de nuevo; tus cambios siguen acá.');
      throw new ApiError(res.status, data);
    }
    return data;
  }
  const asadoPath = (id) => '/api/asados/' + encodeURIComponent(id);

  function fromApi(a) {
    return { version: a.version, state: L.fromRows(a), meta: { name: a.name, event_date: a.event_date, event_time: a.event_time, place_id: a.place_id, grams: a.grams, closed: a.closed } };
  }
  function toApi(d) {
    return {
      version: d.version, name: d.meta.name, event_date: d.meta.event_date, event_time: d.meta.event_time, place_id: d.meta.place_id, grams: d.meta.grams, closed: d.meta.closed,
      expenses: d.state.gastos.map((g) => ({
        id: g.id, description: g.nombre, price: Number(g.precio) || 0, es_carne: g.esCarne, paid_by: g.paidBy || null,
      })),
      participants: d.state.personas.map((p) => ({
        id: p.id, person_id: p.personId || null, name: p.nombre, come_carne: p.comeCarne,
        pagado: false, paid_amount: 0, is_host: p.soyYo, rsvp: p.rsvp,      // what was paid is in `payments`
        plus: p.plus, plus_veg: p.plusVeg, plus_places: p.plusPlaces,
      })),
      payments: d.state.pagos.map((m) => ({ from_id: m.from, to_id: m.to, amount: m.monto })),
    };
  }
  const flat = (d) => clone({ meta: d.meta, gastos: d.state.gastos, personas: d.state.personas, pagos: d.state.pagos });
  function fresh(id, remote) {
    const d = { id, dirty: false, rev: 0, ...fromApi(remote) };
    d.base = flat(d);
    return d;
  }

  // ---------------------------------------------------------------------------
  // Saving: every change goes to this device first, then to the server. What the
  // server doesn't have yet stays marked and is retried until it arrives.
  // ---------------------------------------------------------------------------
  function keep(d) {
    if (mode === 'local') return store.set(LOCAL_KEY, JSON.stringify({ ...d.state, meta: d.meta }));
    const { id, version, meta, state, base, dirty } = d;
    return store.set(CACHE + id, JSON.stringify({ id, version, meta, state, base, dirty }));
  }
  function recall(id) {
    const c = store.json(CACHE + id);
    if (!c || !c.base || !Number.isInteger(c.version)) return null;
    L.upgradePayments(c.state); L.upgradePayments(c.base);      // kept by an older version of the page
    return { ...c, rev: 0 };
  }

  // The organizer is always the same person and is in every open asado.
  const myself = () => {
    if (mode === 'local') return { id: null, name: 'Yo', comeCarne: true };
    const r = roster.find((x) => x.is_me);
    return r ? { id: r.id, name: fullName(r), comeCarne: r.come_carne } : null;
  };
  function addMyself(d) {
    const me = d && !d.meta.closed && myself();
    return !!me && L.ensureHost(d.state, me, ('yo-' + d.id).slice(0, 64));
  }
  const organize = () => { if (addMyself(doc)) changed(); };

  // Bring in what another device saved, keeping this device's unsaved changes.
  function absorb(d, remote) {
    const theirs = fresh(d.id, remote);
    const m = L.merge(d.base || theirs.base, flat(d), theirs.base);
    d.state = { gastos: m.gastos, personas: m.personas, pagos: m.pagos };
    d.meta = m.meta;
    addMyself(d);
    d.version = theirs.version;
    d.base = theirs.base;
    d.rev++;
    keep(d);
    if (d === doc) render();
  }

  function push(d) {
    if (!d.pushing) d.pushing = send(d).finally(() => { d.pushing = null; });
    return d.pushing;
  }
  async function send(d) {
    for (let tries = 0; d.dirty; tries++) {
      const rev = d.rev, sent = flat(d);
      try {
        const r = await api('PUT', asadoPath(d.id), toApi(d));
        d.version = r.version;
        d.base = sent;
        if (d.rev === rev) d.dirty = false;
        keep(d);
      } catch (e) {
        if (e.status !== 409 || !e.data.asado || tries > 8) throw e;
        absorb(d, e.data.asado);
      }
    }
  }

  let timer = null, wait = 0;
  function changed() {
    doc.rev++;
    doc.dirty = mode === 'server';
    const kept = keep(doc);
    if (mode === 'local') { status(kept ? '' : 'error', kept ? '' : 'No se pudo guardar'); return; }
    if (!wait) status('saving', 'Guardando…');
    clearTimeout(timer);
    timer = setTimeout(flush, wait || 700);
  }

  async function flush() {
    clearTimeout(timer);
    const d = doc;
    if (!d || mode !== 'server') return true;
    try {
      await push(d);
      const wasOffline = wait > 0;
      wait = 0;
      if (wasOffline) pushOthers();
      waiting.forEach((id) => autoSave(id));
      if (d === doc) status('saved', 'Guardado');
      return true;
    } catch (e) {
      if (e.status === 404) { await gone(d); return false; }
      if (e.status === 401) return false;             // retried after signing in
      if (e.status === 400) {
        status('error', 'No se pudo guardar');
        notice('El servidor no aceptó un dato de este asado (' + (e.data.field || 'desconocido') + '). Revisalo y volvé a probar.');
        return false;
      }
      wait = Math.min(60000, (wait || 2500) * 2);
      status('error', 'Sin guardar, reintentando');
      timer = setTimeout(flush, wait);
      return false;
    }
  }

  // Asados left with unsaved changes on this device (other than the open one).
  async function pushOthers() {
    for (const k of store.keys()) {
      if (!k.startsWith(CACHE) || (doc && k === CACHE + doc.id)) continue;
      const d = recall(k.slice(CACHE.length));
      if (!d || !d.dirty) continue;
      try { await push(d); } catch (e) {
        if (e.status === 404) store.del(k);
        else if (e.offline || e.status === 401) return;
      }
    }
  }

  async function gone(d) {
    store.del(CACHE + d.id);
    asados = asados.filter((a) => a.id !== d.id);
    if (d !== doc) return;
    d.dirty = false;
    notice('“' + d.meta.name + '” se borró en otro dispositivo.');
    await openFirst();
  }

  // Coming back to the app: pick up what other devices saved.
  async function refresh() {
    const d = doc;
    if (!d || mode !== 'server' || document.body.dataset.view !== 'app') return;
    if (d.dirty) { wait = 0; await flush(); return; }
    try {
      const a = await api('GET', asadoPath(d.id));
      if (d !== doc || d.dirty || d.pushing || a.version <= d.version) return;
      doc = fresh(d.id, a);
      keep(doc);
      organize();
      if (doc.meta.place_id && !placeOf(doc)) loadPlaces();      // added on another device
      render();
    } catch (e) {
      if (e.status === 404) await gone(d);
    }
  }

  function status(kind, text) {
    $('status').dataset.kind = kind;
    $('status').textContent = text;
  }

  // ---------------------------------------------------------------------------
  // Opening asados
  // ---------------------------------------------------------------------------
  let opening = 0;
  // Nothing on screen changes until the contents are here, so a failed load can
  // never leave one asado's people under another's name.
  async function openAsado(id) {
    const turn = ++opening;
    if (doc && doc.dirty) await push(doc).catch(() => {});
    const cached = recall(id);
    let remote = null;
    try {
      remote = await api('GET', asadoPath(id));
    } catch (e) {
      if (turn !== opening) return false;
      if (e.status === 404) {
        store.del(CACHE + id);
        asados = asados.filter((a) => a.id !== id);
        notice('Ese asado ya no existe.');
      } else if (e.status !== 401 && !cached) {
        notice('No se pudo abrir el asado. Revisá la conexión y probá de nuevo.');
      }
      if (e.status === 404 || !cached) { if (doc) render(); return false; }
    }
    if (turn !== opening) return false;
    let next = cached;
    if (remote && cached && cached.dirty) {
      if (remote.version !== cached.version) absorb(cached, remote);
    } else if (remote) {
      next = fresh(id, remote);
    }
    clearTimeout(timer);
    wait = 0;
    doc = next;
    keep(doc);
    store.set(CURRENT_KEY, id);
    status(remote ? 'saved' : 'error', remote ? 'Guardado' : 'Sin conexión, copia guardada');
    organize();
    // Land on the step that needs attention.
    const last = store.get(TAB_KEY);
    showTab(doc.state.personas.length < 2 ? 'gente' : !doc.state.gastos.length ? 'gastos'
      : ['gente', 'gastos', 'cobrar'].includes(last) ? last : 'gente');
    render();
    if (doc.dirty) flush();
    return true;
  }

  async function createAsado(name, { date = null, time = null, place = null } = {}) {
    if (doc && doc.dirty) await push(doc).catch(() => {});
    const id = L.uid();
    const meta = { name, event_date: date, event_time: time, place_id: place, grams: defaultGrams(), closed: false };
    await api('POST', '/api/asados', { id, ...meta });
    asados.unshift({ id, name, event_date: meta.event_date, closed: false });
    opening++;
    clearTimeout(timer);
    doc = { id, version: 0, dirty: false, rev: 0, meta, state: { gastos: [], personas: [], pagos: [] } };
    doc.base = flat(doc);
    keep(doc);
    store.set(CURRENT_KEY, id);
    status('saved', 'Guardado');
    organize();
    showTab('gente');
    render();
  }

  async function openFirst() {
    for (const a of [...asados]) if (await openAsado(a.id)) return;
    if (!asados.length) await createAsado('Asado').catch(() => view('offline'));
    else view('offline');
  }

  // ---------------------------------------------------------------------------
  // Drawing
  // ---------------------------------------------------------------------------
  function view(name) { document.body.dataset.view = name; }

  function showTab(name) {
    tab = name;
    store.set(TAB_KEY, name);
    ['gente', 'gastos', 'cobrar'].forEach((t) => $('p-' + t).classList.toggle('on', t === name));
  }

  function showSection(name) {
    document.body.dataset.section = name;
    document.querySelectorAll('.sections [data-section]').forEach((b) => {
      if (b.dataset.section === name) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    });
    window.scrollTo(0, 0);
  }

  // Updates `el` to match `html` in place. Replacing the nodes would drop the cursor,
  // and would swallow a tap: leaving a name box redraws the page between the press
  // and the release of whatever was tapped. Children with an id are matched by id,
  // so a box never turns into another person's.
  function patch(el, html) {
    const t = document.createElement('template');
    t.innerHTML = html;
    patchChildren(el, t.content);
  }
  function patchChildren(el, next) {
    const wanted = [...next.childNodes];
    wanted.forEach((want, i) => {
      const at = el.childNodes[i] || null;
      let have = want.id ? [...el.children].find((c) => c.id === want.id) : at;
      if (have && (have.nodeName !== want.nodeName || (have.id || '') !== (want.id || ''))) have = null;
      if (!have) { el.insertBefore(want, at); return; }
      if (have !== at) el.insertBefore(have, at);
      if (have.nodeType !== Node.ELEMENT_NODE) { if (have.data !== want.data) have.data = want.data; return; }
      [...have.attributes].forEach((a) => { if (!want.hasAttribute(a.name)) have.removeAttribute(a.name); });
      [...want.attributes].forEach((a) => { if (have.getAttribute(a.name) !== a.value) have.setAttribute(a.name, a.value); });
      if (have.nodeName === 'INPUT' && have !== document.activeElement && have.value !== want.value) have.value = want.value;
      if (have.nodeName === 'OPTION') have.selected = want.hasAttribute('selected');
      patchChildren(have, want);
    });
    while (el.childNodes.length > wanted.length) el.lastChild.remove();
  }

  // Redraws everything.
  function render() {
    renderHeader();
    renderNumbers();
    renderNames();
    showInvites();
  }
  // Everything that depends on amounts, but not the name boxes being typed in.
  function renderNumbers() {
    const s = L.split(doc.state);
    renderTabs(s);
    renderCount(s);
    renderGastos(s);
    renderCobrar(s);
  }

  // A calendar page, and the rest in words: "Jueves, 13:00 · Lo de Juan".
  function dayTile(a) {
    const [, m, d] = a.event_date ? a.event_date.split('-').map(Number) : [];
    return `<span class="day ${a.closed ? 'past' : ''}" aria-hidden="true"><span>${m ? MONTHS[m - 1].slice(0, 3) : 'fecha'}</span><b>${d || '?'}</b></span>`;
  }
  // Read aloud instead of the calendar page.
  const spokenDay = (a) => (a.event_date ? `<span class="sr">${esc(L.longDate(a.event_date))}. </span>` : '');
  function whenLine(a, missing = false) {
    const place = places.find((x) => x.id === a.place_id);
    // The year only when the day and month could be mistaken for a nearer one.
    const far = a.event_date && Math.abs(new Date(a.event_date) - Date.now()) > 300 * 86400000;
    const day = !a.event_date ? '' : L.longDate(a.event_date).split(' ')[0] + (far ? ' (' + a.event_date.slice(0, 4) + ')' : '');
    const lacks = missing ? [!a.event_date && 'fecha', !a.event_time && 'hora', !place && 'lugar'].filter(Boolean).join(', ').replace(/, ([^,]*)$/, ' y $1') : '';
    const text = [[day, a.event_time].filter(Boolean).join(', ') || (missing ? '' : 'sin fecha'), place && place.name, lacks && 'falta ' + lacks].filter(Boolean).join(' · ');
    return text.charAt(0).toUpperCase() + text.slice(1);
  }
  const ICONS = { down: 'M6 9l6 6 6-6', check: 'M5 12l5 5 9-10', lock: 'M7 11V8a5 5 0 0 1 10 0v3M5 11h14v9H5z' };
  const icon = (name) => `<svg class="ico" aria-hidden="true" viewBox="0 0 24 24"><path d="${ICONS[name]}"></path></svg>`;

  function renderHeader() {
    if (mode === 'local') {
      patch($('event-name'), 'Asado en este navegador');
      $('event-name').disabled = true;
      return;
    }
    const item = asados.find((a) => a.id === doc.id);
    const now = { id: doc.id, name: doc.meta.name, event_date: doc.meta.event_date, event_time: doc.meta.event_time, place_id: doc.meta.place_id, closed: !!doc.meta.closed };
    if (item) Object.assign(item, now); else asados.unshift(now);
    asados = L.sortAsados(asados);
    store.set(LIST_KEY, JSON.stringify(asados.map(({ id, name, event_date, event_time, place_id, closed }) => ({ id, name, event_date, event_time, place_id, closed }))));
    patch($('event-day'), dayTile(now));
    patch($('event-name'), `<span>${esc(now.name)}</span>${now.closed ? icon('lock') + '<span class="sr">, cerrado</span>' : ''}${icon('down')}<span class="sr">, ver todos los asados</span>`);
    patch($('event-when'), spokenDay(now) + esc(whenLine(now, !now.closed)));
    if ($('d-list').open) renderAsados();
  }
  function renderAsados() {
    const rows = (closed) => asados.filter((a) => !!a.closed === closed).map((a) => `<button class="row" id="al-${esc(a.id)}" data-do="asado-open" data-id="${esc(a.id)}" ${a.id === doc.id ? 'aria-current="true"' : ''}>
      ${dayTile(a)}<span class="grow">${esc(a.name)}<small>${spokenDay(a)}${esc(whenLine(a))}</small></span>${a.id === doc.id ? icon('check') : closed ? icon('lock') : ''}</button>`).join('');
    const done = rows(true);
    patch($('asado-list'), rows(false) + (done && `<h3 id="al-done">Cerrados</h3>${done}`));
  }

  function renderTabs(s) {
    const cobrar = !s.n || !s.total ? 'sin datos' : s.carneSinDueno ? 'revisar carne'
      : s.nFalta ? 'falta ' + fmt(s.falta) : 'listo';
    patch($('tabs'), [
      ['gente', 'Gente', plural(s.n, 'persona')],
      ['gastos', 'Gastos', fmt(s.total)],
      ['cobrar', 'Cobrar', cobrar],
    ].map(([k, name, sub]) => `<button data-do="tab" data-tab="${k}" ${tab === k ? 'aria-current="step"' : ''}>${name}<span>${esc(sub)}</span></button>`).join(''));
  }

  const COUNTS = [6, 8, 10, 12, 15, 20], GRAMS = [300, 400, 500];
  function renderCount(s) {
    const g = doc.meta.grams;
    const chip = (act, n, on, text) => `<button id="${act}-${n}" data-do="${act}" data-n="${n}" aria-pressed="${on}">${text}</button>`;
    patch($('gente-top'), `
      <div class="count">
        <button class="round" id="count-less" data-do="count-step" data-n="-1" aria-label="Uno menos">−</button>
        <output aria-live="polite" aria-label="Cantidad de personas">${s.n}</output>
        <button class="round" id="count-more" data-do="count-step" data-n="1" aria-label="Uno más">+</button>
      </div>
      <div class="chips" role="group" aria-label="Cantidad de personas">${COUNTS.map((n) => chip('count', n, n === s.n, n)).join('')}</div>
      <div class="row"><span class="grow">No comen carne</span><span class="stepper">
        <button class="toggle" id="veg-less" data-do="veg" data-n="-1" aria-label="Uno menos sin carne">−</button><b>${s.n - s.nCarne}</b>
        <button class="toggle" id="veg-more" data-do="veg" data-n="1" aria-label="Uno más sin carne">+</button></span></div>
      <div class="sum"><span>Carne para comprar<br>${g} g para ${plural(s.nCarne, 'persona')}</span><b id="kg">${esc(fmtKg(L.kilos(doc.state, g)))}</b></div>
      <div class="chips" role="group" aria-label="Gramos de carne por persona">${GRAMS.map((n) => chip('grams', n, n === g, n + ' g')).join('')}
        <input type="text" id="grams-other" inputmode="numeric" maxlength="4" data-change="grams" placeholder="otro" aria-label="Otra cantidad de gramos" value="${GRAMS.includes(g) ? '' : g}"></div>`);
  }

  function renderNames() {
    patch($('gente-list'), doc.state.personas.map((p) => {
      const blank = L.isUnnamed(p);
      const food = p.rsvp === 'no' ? '' : [p.comeCarne ? 'Come carne' : 'Sin carne', p.plus ? 'trae ' + p.plus + (p.plusVeg ? ', ' + p.plusVeg + ' sin carne' : '') : ''].filter(Boolean).join(' · ');
      return `<button class="row ${blank ? 'blank' : ''}" id="w-${esc(p.id)}" data-do="persona-edit" data-id="${esc(p.id)}">
        <span class="grow">${esc(label(p))}<small>${esc(food)}</small></span>
        ${p.plus && p.rsvp !== 'no' ? `<span class="plus">+${p.plus}</span>` : ''}
        ${p.soyYo ? '<small>Vos</small>' : p.rsvp === 'yes' ? '<small class="yes">✓ Viene</small>' : p.rsvp === 'no' ? '<small class="no">No viene</small>'
          : blank ? '<small>Poner nombre</small>' : mode === 'local' ? '' : '<small>Sin responder</small>'}
        <span class="chev" aria-hidden="true">›</span></button>`;
    }).join('') || '<p class="empty">Elegí cuántos son y se crean todos los lugares.</p>');
    const guests = doc.state.personas.filter((p) => !p.soyYo);
    const answered = (v) => guests.filter((p) => (p.rsvp || null) === v).length;
    const yes = answered('yes'), no = answered('no');
    $('invite-note').textContent = yes || no
      ? [yes === 1 ? '1 confirmó' : yes + ' confirmaron', no ? (no === 1 ? '1 no viene' : no + ' no vienen') : '', answered(null) ? answered(null) + ' sin responder' : ''].filter(Boolean).join(' · ')
      : 'Cada uno confirma, elige si come carne y carga lo que gastó.';
  }

  const big = (text) => `<b class="${text.length > 8 ? 'long' : ''}">${esc(text)}</b>`;
  const meatWarning = (s) => (s.carneSinDueno ? `<div class="warn" role="alert"><b>Nadie come carne, pero hay ${esc(fmt(s.carneSinDueno))} de carne.</b>
      <p>Así nadie la pagaría.</p><button class="btn" data-do="meat-for-all">Dividirla entre todos</button></div>` : '');

  function renderGastos(s) {
    const payer = (g) => { const who = nameOf(g.paidBy); return who === 'Vos' ? 'Pagaste vos' : 'Pagó ' + who; };
    patch($('gastos-body'), `
      <div class="sum"><span>Total</span>${big(fmt(s.total))}</div>
      ${s.n && s.total ? `<div class="pair"><span>Le toca a cada uno <b>${esc(fmt(s.base + (s.nCarne ? s.extra : 0)))}</b></span>
        ${s.nCarne && s.nCarne < s.n ? `<span>Sin carne <b>${esc(fmt(s.base))}</b></span>` : ''}</div>` : ''}
      ${meatWarning(s)}
      <button class="btn wide" id="gasto-add" data-do="gasto-new">Agregar gasto</button>
      ${doc.state.gastos.map((g) => `<button class="row" id="g-${esc(g.id)}" data-do="gasto-edit" data-id="${esc(g.id)}">
        <span class="grow">${esc(g.nombre) || 'Sin descripción'}<small>${esc([g.esCarne ? 'Carne' : '', payer(g)].filter(Boolean).join(' · '))}</small></span>
        <span class="num">${esc(fmt(g.precio))}</span></button>`).join('')
        || '<p class="empty">Todavía no hay gastos. Cargá la carne, el carbón, las bebidas…</p>'}`);
  }

  function closing() {
    if (mode === 'local') return '';
    return doc.meta.closed
      ? `<div class="closed"><b>Asado cerrado</b><p>Los invitados ven su cuenta en su link y ya no pueden cambiar nada.</p>
          <div class="actions"><button class="btn primary" data-do="invite">Mandar las cuentas</button>
          <button class="btn" data-do="reopen">Reabrir</button></div></div>`
      : `<div class="closed"><p>Cuando ya no falte cargar nada, cerralo: los invitados dejan de poder cambiar sus gastos y ven cuánto les toca.</p>
          <button class="btn wide" data-do="close-asado">Cerrar asado</button></div>`;
  }

  function renderCobrar(s) {
    if (!s.n || !s.total) {
      patch($('cobrar-body'), (doc.meta.closed ? closing() : '') + (s.n
        ? '<p class="empty">Cargá los gastos para ver cuánto paga cada uno.</p><button class="btn wide" data-do="tab" data-tab="gastos">Ir a Gastos</button>'
        : '<p class="empty">Primero elegí cuántos son.</p><button class="btn wide" data-do="tab" data-tab="gente">Ir a Gente</button>'));
      return;
    }
    const people = [...doc.state.personas].sort((a, b) => (b.soyYo ? 1 : 0) - (a.soyYo ? 1 : 0));
    const mine = s.people[s.hostId || ''].balance;
    const pay = (from, to, monto, done) => `<div class="row" id="${done ? 'pd' : 'pt'}-${esc(from)}-${esc(to)}"><span class="grow">${esc(nameOf(from))}${done ? ` <small>a ${esc(nameOf(to))}</small>` : ''}</span>
      <span class="num">${esc(fmt(monto))}</span>
      <button class="toggle ${done ? 'done' : ''}" id="${done ? 'bd' : 'bt'}-${esc(from)}-${esc(to)}" data-do="${done ? 'unpay' : 'pay'}" data-from="${esc(from)}" data-to="${esc(to)}" aria-label="${
        esc(done ? 'Deshacer el pago de ' + nameOf(from) + ' a ' + nameOf(to) : 'Marcar que ' + nameOf(from) + ' le pagó a ' + nameOf(to))}">${done ? 'Deshacer' : nameOf(from) === 'Vos' ? 'Ya pagué' : 'Ya pagó'}</button></div>`;
    // One block per person who is owed, the one who put the most first.
    const owed = [...new Set(s.transfers.map((t) => t.to))].sort((a, b) => s.people[b].put - s.people[a].put);
    patch($('cobrar-body'), `
      <div class="sum"><span>${s.listo ? 'Todo saldado' : 'Falta pagar'}<br>${s.nFalta ? plural(s.nFalta, 'pago') : ''}</span>${big(fmt(s.falta))}</div>
      <div class="pair">${Math.abs(mine) > L.CENT ? `<span>${mine > 0 ? 'Vos tenés que pagar' : 'A vos te deben'} <b>${esc(fmt(Math.abs(mine)))}</b></span>` : ''}
        ${s.pagado ? `<span>Ya se pagaron <b>${esc(fmt(s.pagado))}</b></span>` : ''}</div>
      ${meatWarning(s)}
      ${owed.map((to) => `<h2 id="po-${esc(to)}">${to === (s.hostId || '') ? 'Te pagan a vos' : 'Le pagan a ' + esc(nameOf(to))}<small>puso ${esc(fmt(s.people[to].put))}</small></h2>
        ${s.transfers.filter((t) => t.to === to).map((t) => pay(t.from, t.to, t.amount, false)).join('')}`).join('')}
      ${doc.state.pagos.length ? `<h2 id="h-pagado">Ya pagado</h2>${doc.state.pagos.map((m) => pay(m.from, m.to, m.monto, true)).join('')}` : ''}
      <h2 id="h-cuentas">La cuenta de cada uno</h2>
      ${people.map((p) => {
        const x = s.people[p.id];
        const several = p.plus && p.rsvp !== 'no', plus = several ? ` <span class="plus">+${p.plus}</span>` : '';
        const notes = [several ? L.heads(p) + ' personas' : '', p.rsvp === 'no' ? 'no vino' : 'le toca ' + fmt(x.share), x.put ? 'puso ' + fmt(x.put) : '',
          x.settled > 0 ? 'ya pagó ' + fmt(x.settled) : x.settled < 0 ? 'ya recibió ' + fmt(-x.settled) : ''].filter(Boolean).join(' · ');
        const owes = x.balance > L.CENT, back = x.balance < -L.CENT;
        return `<div class="row" id="cw-${esc(p.id)}"><span class="grow">${esc(label(p))}${p.soyYo ? ' (vos)' : ''}${plus}<small>${esc(notes)}</small></span>
          <span class="num ${back ? 'back' : ''}">${owes || back ? `<small>${owes ? 'debe' : 'recibe'}</small>${esc(fmt(Math.abs(x.balance)))}` : '<small>a mano</small>'}</span></div>`;
      }).join('')}
      ${closing()}`);
  }

  // ---------------------------------------------------------------------------
  // Dialogs
  // ---------------------------------------------------------------------------
  const open = (id) => { if (!$(id).open) $(id).showModal(); };
  const close = (id) => $(id).close();

  let answer = null;
  function ask(message, { yes = 'Borrar', info = false } = {}) {
    if (answer) answer(false);
    $('confirm-msg').textContent = message;
    $('confirm-yes').textContent = yes;
    $('confirm-yes').className = info ? 'btn primary push' : 'btn danger-solid';
    $('confirm-no').hidden = info;
    open('d-confirm');
    return new Promise((resolve) => { answer = resolve; });
  }
  const notice = (message) => ask(message, { yes: 'Entendido', info: true });
  function reply(value) {
    const resolve = answer;
    answer = null;
    close('d-confirm');
    if (resolve) resolve(value);
  }
  $('d-confirm').addEventListener('close', () => { if (answer) reply(false); });

  // ---- People ----
  function linkTo(p, r) {
    p.personId = r.id;
    p.nombre = fullName(r);
    p.comeCarne = !!r.come_carne;     // copied once; later changes here stay here
  }
  // Call only when the name was edited. A full, unambiguous name links to a saved person.
  function rename(p, value) {
    const v = value.trim();
    if (!v) {
      if (!L.isUnnamed(p) || !p.nombre) p.nombre = L.newPersona(doc.state.personas).nombre;
      p.personId = null;
      return;
    }
    p.nombre = v;
    const linked = roster.find((r) => r.id === p.personId);
    if (linked && fullName(linked) === v) return;
    p.personId = null;
    const same = roster.filter((r) => L.sameName(fullName(r), v));
    if (same.length === 1 && !doc.state.personas.some((x) => x.personId === same[0].id)) linkTo(p, same[0]);
  }

  let editing = null;      // id of the person or expense in the open dialog

  // "Mis personas" opens to fill places or, from someone's window, to say who they are.
  let linking = null;      // participant id, in the second case
  function openPicker(id) {
    linking = id;
    const p = id && persona(id);
    $('t-picker').textContent = p ? '¿Quién es ' + label(p) + '?' : 'Mis personas';
    $('picker-hint').textContent = p ? 'Queda con el nombre y el número que tenés guardados.' : 'Tocá a alguien para ponerlo en el primer lugar sin nombre.';
    $('picker-close').textContent = p ? 'Cancelar' : 'Listo';
    $('picker-close').classList.toggle('primary', !p);
    $('picker-q').value = '';
    renderPicker();
    open('d-picker');
  }
  function renderPersonaLink() {
    const p = persona(editing);
    if (!p) return;
    const r = p.personId && roster.find((x) => x.id === p.personId);
    patch($('p-link'), p.personId
      ? `<div class="head"><span>✓ En mis personas${r ? ': ' + esc(fullName(r)) : ''}</span><button type="button" class="minor" id="pl-change" data-do="link">Cambiar</button></div>`
      : '<button type="button" class="btn wide" id="pl-link" data-do="link">Vincular con mis personas</button>');
    $('p-save-row').hidden = mode === 'local' || !!p.personId || L.isUnnamed(p);   // new names are saved anyway
  }
  // The saved name, number and carne come along; if they already answered, their carne stays.
  function linkPersona(r) {
    const p = persona(linking);
    close('d-picker');
    if (!p || !r) return;
    const meat = p.comeCarne;
    linkTo(p, r);
    if (p.rsvp) p.comeCarne = meat;
    if (draft.meat === opened.meat) draft.meat = p.comeCarne;
    opened.meat = p.comeCarne;
    changed(); render();
    $('t-persona').textContent = $('p-name').value = p.nombre;
    $('p-save').checked = false;
    paintPersona();
    showPersonaExtras(p);
  }
  function showPersonaExtras(p) {
    renderPersonaLink();
    $('p-who').hidden = $('p-link').hidden = $('p-delete').hidden = !!p.soyYo;
    if (p.soyYo) $('p-save-row').hidden = true;
    renderPersonaInvite();
    if (!$('p-invite').hidden && !(invited() && invites.people[p.id])) loadInvites();
  }

  function renderPicker() {
    const q = $('picker-q').value.trim(), find = L.plain(q);
    const p = linking && persona(linking);
    const used = new Set(doc.state.personas.map((x) => x.personId).filter(Boolean));
    const hits = roster.filter((r) => L.plain(fullName(r)).includes(find));
    if (p) {      // the likely ones first
      const far = new Map(hits.map((r) => [r, used.has(r.id) || !L.alike(p.nombre, fullName(r))]));
      hits.sort((a, b) => far.get(a) - far.get(b));
    }
    const known = roster.some((r) => L.plain(fullName(r)) === find);
    patch($('picker-list'), (q && !known ? `<button type="button" class="row" data-do="pick-new"><span class="grow">Agregar “${esc(q)}”</span><small>persona nueva</small></button>` : '')
      + hits.map((r) => `<button type="button" class="row" data-do="pick" data-id="${esc(r.id)}" ${used.has(r.id) ? 'disabled' : ''}>
          <span class="grow">${esc(fullName(r))}</span><small>${p && p.personId === r.id ? 'vinculado' : used.has(r.id) ? 'ya está' : r.come_carne ? 'come carne' : 'sin carne'}</small></button>`).join('')
      || '<p class="empty">Todavía no guardaste a nadie. Escribí un nombre para agregarlo.</p>');
  }
  // Fill the first unnamed place, or add one when everybody has a name.
  function place(fill) {
    let p = doc.state.personas.find((x) => L.isUnnamed(x));
    if (!p) { p = L.newPersona(doc.state.personas); doc.state.personas.push(p); }
    fill(p);
    changed();
    render();
    $('picker-q').value = '';
    renderPicker();
    $('picker-q').focus();
  }
  async function pickNew() {
    const name = $('picker-q').value;
    if (linking && name.trim()) {
      try { linkPersona(await addToRoster(name, persona(linking).comeCarne)); } catch (e) { if (e.status !== 401) rosterFailed(); }
    } else if (name.trim()) place((p) => nameAndSave(p, name));
  }

  // ---- Saved people ----
  async function loadRoster() {
    try { roster = await api('GET', '/api/people'); } catch (e) { return; }
    renderRoster();
    if (doc && mode === 'server' && addMyself(doc)) { changed(); render(); }
  }
  function renderRoster() {
    patch($('roster-names'), roster.map((r) => `<option value="${esc(fullName(r))}"></option>`).join(''));
    const twice = L.repeated(roster.map((r) => ({ id: r.id, name: fullName(r), phone: r.phone })));
    const is = { meat: (r) => r.come_carne, veg: (r) => !r.come_carne, phone: (r) => !r.phone && !r.is_me, twice: (r) => twice.has(r.id) };
    if (!twice.size) filters.delete('twice');
    patch($('roster-filters'), [['meat', 'Come carne'], ['veg', 'Sin carne'], ['phone', 'Sin número'], ['twice', 'Repetidas']]
      .filter(([k]) => k !== 'twice' || twice.size)
      .map(([k, text]) => `<button id="rf-${k}" data-do="roster-filter" data-k="${k}" aria-pressed="${filters.has(k)}">${text} <b>${roster.filter(is[k]).length}</b></button>`).join(''));
    const q = $('roster-q').value.trim(), find = L.plain(q), digits = q.replace(/\D/g, '');
    const shown = roster.filter((r) => (L.plain(fullName(r)).includes(find) || (digits.length > 2 && (r.phone || '').includes(digits))) && [...filters].every((k) => is[k](r)))
      .sort((a, b) => !!b.is_me - !!a.is_me);
    const add = q && !/^[\d\s+()-]+$/.test(q) && !roster.some((r) => L.sameName(fullName(r), q))
      ? `<button class="row" id="roster-add" data-do="contact" data-name="${esc(q)}"><span class="grow">Agregar “${esc(q)}”</span><small>persona nueva</small></button>` : '';
    patch($('roster-list'), shown.map((r) => `<button class="row" id="rw-${esc(r.id)}" data-do="contact" data-id="${esc(r.id)}">
      <span class="grow">${esc(fullName(r))}${r.is_me ? ' (vos)' : ''}<small>${r.phone ? '+' + esc(r.phone) : ''}</small></span>
      <span class="tags">${is.twice(r) ? '<span class="tag warned">Repetida</span>' : ''}${is.phone(r) ? '<span class="tag missing">Sin número</span>' : ''}<span class="tag ${r.come_carne ? 'meat">Carne' : 'veg">Sin carne'}</span></span>
      <span class="chev" aria-hidden="true">›</span></button>`).join('') + add
      || `<p class="empty">${roster.length ? 'Nadie coincide con esa búsqueda.' : 'Todavía no hay nadie.'}</p>`);
  }
  const filters = new Set();      // of Personas: meat or veg, phone, twice
  // While writing a name: who is already saved with one like it.
  function renderAlike() {
    const name = $('c-name').value, find = L.plain(name);
    const like = find.length < 2 ? [] : roster.filter((r) => r.id !== contact && (L.alike(name, fullName(r)) || L.plain(fullName(r)).includes(find))).slice(0, 3);
    patch($('c-like'), contact || !like.length ? '' : `<p class="hint">¿Es alguien que ya tenés?</p>${like.map((r) =>
      `<button type="button" class="row" data-do="contact" data-id="${esc(r.id)}"><span class="grow">${esc(fullName(r))}</span><span class="chev" aria-hidden="true">›</span></button>`).join('')}`);
  }
  let contact = null;      // id of the saved person in the open dialog, null = a new one
  function openContact(id, name = '') {
    const r = roster.find((x) => x.id === id);
    contact = r ? r.id : null;
    $('t-contact').textContent = r ? fullName(r) : 'Nueva persona';
    $('c-name').value = r ? fullName(r) : name;
    renderAlike();
    $('c-meat').checked = r ? !!r.come_carne : true;
    $('c-phone').value = r && r.phone ? '+' + r.phone : '';
    $('c-phone-error').textContent = '';
    $('c-pick').hidden = !(navigator.contacts && navigator.contacts.select);
    $('c-delete').hidden = !r || !!r.is_me;
    open('d-contact');
    if (!r) $('c-name').focus();
  }

  // ---- Places ----
  async function loadPlaces() {
    try { places = await api('GET', '/api/places'); } catch (e) { return; }
    keepPlaces();
  }
  function keepPlaces() {
    places.sort((a, b) => a.name.localeCompare(b.name, 'es'));
    store.set(PLACES_KEY, JSON.stringify(places));
    renderPlaces();
    if (doc) { renderHeader(); showInvites(); }
  }
  function renderPlaces() {
    patch($('place-list'), places.map((x) => `<button class="row" id="lw-${esc(x.id)}" data-do="place" data-id="${esc(x.id)}">
      <span class="grow">${esc(x.name)}<small>${esc(x.address || 'Sin dirección')}</small></span><span class="chev" aria-hidden="true">›</span></button>`).join('')
      || '<p class="empty">Todavía no guardaste ningún lugar.</p>');
  }
  function renderPlaceOptions(chosen) {
    patch($('asado-place'), `<option value="">Sin lugar</option>${places.map((x) => `<option value="${esc(x.id)}">${esc(x.name)}</option>`).join('')}<option value="+">+ Nuevo lugar…</option>`);
    $('asado-place').value = places.some((x) => x.id === chosen) ? chosen : '';
    placeBefore = $('asado-place').value;
  }
  let placeBefore = '';    // what the select goes back to if the new place isn't saved
  let placeId = null, placeFor = null;      // the place in the dialog, and whether the asado's window opened it
  function openPlace(id, forAsado = false) {
    const x = places.find((y) => y.id === id);
    placeId = x ? x.id : null;
    placeFor = forAsado;
    $('t-place').textContent = x ? x.name : 'Nuevo lugar';
    $('pl-name').value = x ? x.name : '';
    $('pl-address').value = x ? x.address : '';
    $('pl-error').textContent = '';
    $('pl-delete').hidden = !x;
    clearSearch();
    open('d-place');
    if (!x) $('pl-name').focus();
  }
  // Suggestions while typing. Whatever is in the box is what gets saved, picked or not.
  let searchTimer = null, searchTurn = 0;
  function clearSearch(note = '') {
    clearTimeout(searchTimer);
    searchTurn++;
    patch($('pl-results'), '');
    $('pl-note').textContent = note;
  }
  function searchAddress() {
    const q = $('pl-address').value.trim();
    clearTimeout(searchTimer);
    const turn = ++searchTurn;
    if (q.length < 3) { clearSearch(); return; }
    searchTimer = setTimeout(async () => {
      let r = null;
      try { r = await api('POST', '/api/places/search', { q }); } catch (e) { /* said below */ }
      if (turn !== searchTurn || !$('d-place').open) return;
      const found = (r && r.results) || [];
      patch($('pl-results'), found.map((a) => `<button type="button" class="row" data-do="address" data-address="${esc(a)}"><span class="grow">${esc(a)}</span></button>`).join(''));
      $('pl-note').textContent = !r ? 'No se pudo buscar. Podés escribir la dirección completa a mano.'
        : r.off ? 'Las sugerencias todavía no están conectadas. Escribí la dirección completa.' : found.length ? '' : 'Sin sugerencias. Podés dejarla como la escribiste.';
    }, 500);
  }

  const names = (full) => {
    const [name, ...rest] = full.trim().split(/\s+/);
    return { name, last_name: rest.join(' ') };
  };
  const rosterFailed = () => notice('No se pudo guardar el cambio. Revisá la conexión y probá de nuevo.');
  async function addToRoster(full, come_carne) {
    const same = roster.find((r) => L.sameName(fullName(r), full));
    if (same) return same;
    const r = { id: L.uid(), ...names(full), come_carne };
    await api('POST', '/api/people', r);
    roster.push(r);
    roster.sort((a, b) => fullName(a).localeCompare(fullName(b), 'es'));
    renderRoster();
    return r;
  }
  // Newly named people are saved to "Mis personas" on their own. For the rest of the
  // visit the saved entry follows them, so fixing a typo or marking "Sin carne" right
  // after doesn't leave a wrong or duplicate entry behind.
  const autoSaved = new Set();      // roster ids created this way
  const waiting = new Set();        // participant ids to retry when the connection is back
  const savingNow = new Set();
  async function autoSave(id) {
    const p = doc && persona(id);
    if (mode === 'local' || !p || p.personId || L.isUnnamed(p) || savingNow.has(id)) return;
    const name = p.nombre;
    if (roster.some((r) => L.sameName(fullName(r), name))) return;   // namesake already saved
    savingNow.add(id);
    try {
      const r = await addToRoster(name, p.comeCarne);
      autoSaved.add(r.id);
      waiting.delete(id);
      const now = doc && persona(id);
      if (now && !now.personId) {
        now.personId = r.id;
        changed();
        follow(now);                // edited while it was being saved
      }
    } catch (e) { waiting.add(id); } finally { savingNow.delete(id); }
  }
  function follow(p) {
    const r = autoSaved.has(p.personId) && roster.find((x) => x.id === p.personId);
    if (!r || L.isUnnamed(p)) return;
    const next = { ...names(p.nombre), come_carne: p.comeCarne };
    if (fullName(next) !== fullName(r) || next.come_carne !== r.come_carne) editRoster(r.id, next);
  }
  // Applies a name typed by the user and keeps "Mis personas" in step.
  function nameAndSave(p, value) {
    const entry = p.personId;
    const v = value.trim();
    const known = roster.some((r) => r.id !== entry && L.sameName(fullName(r), v));
    if (v && !known && autoSaved.has(entry)) { p.nombre = v; follow(p); return; }
    rename(p, value);
    autoSave(p.id);
  }
  async function editRoster(id, change) {
    const r = roster.find((x) => x.id === id);
    const next = { ...r, ...change };
    try {
      await api('PUT', '/api/people/' + encodeURIComponent(id), { name: next.name, last_name: next.last_name, come_carne: !!next.come_carne, phone: change.phone });
      Object.assign(r, next);
    } catch (e) { if (e.status !== 401) rosterFailed(); renderRoster(); return false; }
    renderRoster();
    return true;
  }

  // ---- Invites: each person's link goes out through the host's own WhatsApp ----
  let invites = null;      // { id: asado, url, group, people: {participantId: {key, claimed, sent, billed}} }
  const invited = () => (invites && invites.id === doc.id ? invites : null);
  const linkOf = (key) => invites.url + '/#' + key;
  const metaFor = () => ({ ...doc.meta, place: placeOf(doc) });
  // `x` is this person's part of L.split().
  const messageFor = (p, key, x) => {
    if (!doc.meta.closed) return L.inviteText(label(p), metaFor(), linkOf(key));
    const named = (list, me) => list.map((m) => ({ name: nameOf(m.id, me), amount: m.amount }));
    return L.billText(label(p), doc.meta, { pay: named(x.pay, 'mí'), get: named(x.get, 'yo') }, linkOf(key), L.heads(p));
  };

  // Links are made for everybody up front: a phone only opens WhatsApp straight from the
  // tap, so the address has to be ready before it.
  let loadingInvites = false;
  async function loadInvites() {
    const d = doc;
    if (loadingInvites) return;
    loadingInvites = true;
    try {
      await flush();
      if (d.dirty) throw new ApiError(0);
      if (d.meta.place_id && !placeOf(d)) await loadPlaces();
      invites = { id: d.id, ...await api('POST', asadoPath(d.id) + '/invites', {}) };
      if (d === doc) showInvites();
    } catch (e) {
      if (e.status !== 401 && !invited()) {
        const failed = '<p class="empty">No se pudieron preparar los links. Revisá la conexión y probá de nuevo.</p>';
        patch($('invite-list'), failed);
        patch($('p-invite'), failed);
      }
    } finally { loadingInvites = false; }
  }
  function showInvites() {
    if ($('d-invite').open) renderInvites();
    if ($('d-persona').open) renderPersonaInvite();
  }
  // The same, for the person whose window is open.
  function renderPersonaInvite() {
    const p = persona(editing), inv = invited(), closed = doc.meta.closed;
    $('p-invite').hidden = !p || p.soyYo || mode === 'local' || L.isUnnamed(p);
    if ($('p-invite').hidden) return;
    const title = `<h3>${closed ? 'Su cuenta' : 'Invitación'}</h3>`;
    const mine = inv && inv.people[p.id];
    if (inv && !inv.url) { patch($('p-invite'), title + '<p class="hint">Falta conectar la dirección pública (PUBLIC_URL) en el servidor.</p>'); return; }
    if (!mine) { patch($('p-invite'), title + '<p class="hint">Preparando el link…</p>'); return; }
    const r = roster.find((x) => x.id === p.personId), phone = r && r.phone, done = closed ? mine.billed : mine.sent;
    const note = closed ? (done ? 'Enviada' : 'Sin enviar') : p.rsvp ? 'Ya respondió' : done ? 'Enviada, sin responder' : 'Sin enviar';
    const number = `data-do="phone" data-id="${esc(p.id)}"`;
    patch($('p-invite'), `<div class="head">${title}<small>${note}</small></div>
      ${phone ? `<div class="head"><span>+${esc(phone)}</span><button type="button" class="minor" id="pi-phone" ${number}>Cambiar número</button></div>`
        : `<button type="button" class="btn wide" id="pi-add" ${number}>Agregar número</button>`}
      <a class="btn wide ${done || (!closed && p.rsvp) ? '' : 'primary'}" id="pi-send" data-do="invite-sent" data-id="${esc(p.id)}" target="_blank" rel="noopener noreferrer"
        href="${esc(L.waLink(phone, messageFor(p, mine.key, L.split(doc.state).people[p.id])))}">${done ? 'Reenviar' : 'Enviar'} por WhatsApp</a>
      <button type="button" class="minor" id="pi-copy" data-do="persona-copy" data-id="${esc(p.id)}" aria-live="polite">Copiar su link</button>`);
  }
  function renderInvites() {
    const inv = invited(), closed = doc.meta.closed;
    $('t-invite').textContent = closed ? 'Mandar las cuentas' : 'Invitar';
    $('invite-group').hidden = closed || !inv || !inv.url;
    if (!inv) { patch($('invite-list'), '<p class="empty">Preparando los links…</p>'); return; }
    if (!inv.url) { patch($('invite-list'), '<p class="empty">Falta conectar la dirección pública (PUBLIC_URL) en el servidor.</p>'); return; }
    const s = L.split(doc.state);
    const people = doc.state.personas.filter((p) => !p.soyYo && !L.isUnnamed(p));
    const blank = L.going(doc.state).filter((p) => !p.soyYo && L.isUnnamed(p)).length;
    patch($('invite-list'), people.map((p) => {
      const mine = inv.people[p.id];
      const r = roster.find((x) => x.id === p.personId);
      const phone = r && r.phone, balance = s.people[p.id].balance;
      const done = mine && (closed ? mine.billed : mine.sent);
      const answer = p.rsvp === 'yes' ? 'Viene' + plusTag(p) + ' · ' + (p.comeCarne ? 'carne' : 'sin carne') : p.rsvp === 'no' ? 'No viene' : done && !closed ? 'Enviado, sin responder' : '';
      const money = balance > L.CENT ? 'debe ' + fmt(balance) : balance < -L.CENT ? 'recibe ' + fmt(-balance) : 'a mano';
      const note = [closed ? money : answer, closed && done ? 'enviada' : ''].filter(Boolean).join(' · ');
      return `<div class="row" id="iw-${esc(p.id)}"><span class="grow">${esc(label(p))}<small>${esc(note)}</small></span>
        ${!phone ? `<button type="button" class="btn" id="in-${esc(p.id)}" data-do="phone" data-id="${esc(p.id)}" aria-label="Agregar número de ${esc(label(p))}">Agregar número</button></div>` : `${mine ? `<a class="btn ${done || (!closed && p.rsvp) ? '' : 'primary'}" id="ia-${esc(p.id)}" data-do="invite-sent" data-id="${esc(p.id)}" target="_blank" rel="noopener noreferrer"
          href="${esc(L.waLink(phone, messageFor(p, mine.key, s.people[p.id])))}" aria-label="${done ? 'Reenviar' : 'Enviar'} por WhatsApp a ${esc(label(p))}">${done ? 'Reenviar' : 'Enviar'}</a>` : ''}
        <button type="button" class="icon" id="ip-${esc(p.id)}" data-do="phone" data-id="${esc(p.id)}" aria-label="Número y link de ${esc(label(p))}">⋯</button></div>`}`;
    }).join('') + (blank && !closed ? `<p class="hint" id="invite-blank">${blank === 1 ? 'Queda 1 lugar' : 'Quedan ' + blank + ' lugares'} sin nombre: ${blank === 1 ? 'lo ocupa quien entre' : 'los ocupan quienes entren'} con el link del grupo.</p>` : '')
      || '<p class="empty">Todavía nadie tiene nombre. Ponelos en Gente o compartí el link del grupo.</p>');
    if (people.some((p) => !inv.people[p.id])) loadInvites();      // named or added since
  }
  async function resetLink(participant_id) {
    try {
      invites = { id: doc.id, ...await api('POST', asadoPath(doc.id) + '/invites/reset', { participant_id }) };
      showInvites();
      return true;
    } catch (e) { if (e.status !== 401) notice('No se pudo cambiar el link. Revisá la conexión y probá de nuevo.'); return false; }
  }

  // ---- Phone numbers (kept in "Mis personas") ----
  let phoneFor = null;     // participant id
  function openPhone(p) {
    const r = roster.find((x) => x.id === p.personId);
    phoneFor = p.id;
    $('t-phone').textContent = label(p);
    $('phone').value = r && r.phone ? '+' + r.phone : '';
    $('phone-error').textContent = '';
    $('phone-pick').hidden = !(navigator.contacts && navigator.contacts.select);
    const mine = invited() && invites.people[p.id];
    $('phone-reset').hidden = !mine;
    // Without saving a number: WhatsApp asks which chat.
    $('phone-skip').hidden = !mine || !!(r && r.phone);
    if (mine) {
      $('phone-skip').dataset.id = p.id;
      $('phone-skip').href = L.waLink('', messageFor(p, mine.key, L.split(doc.state).people[p.id]));
    }
    open('d-phone');
    $('phone').focus();
  }

  // ---- One person: what the window shows until "Guardar" ----
  let draft = null, opened = null;      // { rsvp, meat, plus, veg }, now and when it was opened
  function paintPersona() {
    const p = persona(editing), press = (id, on) => $(id).setAttribute('aria-pressed', String(on));
    const coming = p.soyYo || draft.rsvp !== 'no', count = 1 + draft.plus;
    $('p-answer').hidden = !!p.soyYo;
    press('p-yes', draft.rsvp === 'yes'); press('p-no', draft.rsvp === 'no');
    press('p-meat', draft.meat); press('p-veg', !draft.meat);
    $('p-note').textContent = !coming ? 'No cuenta ni paga.'
      : (draft.rsvp || p.soyYo || mode === 'local' ? '' : 'Todavía no respondió. ') + (count > 1 ? 'Cuenta y paga por ' + count + ' personas.' : 'Cuenta y paga por una persona.');
    $('p-more').dataset.open = String(coming);
    $('p-bring').hidden = draft.plus > 0;
    $('p-group').dataset.open = String(draft.plus > 0);
    $('p-plus').textContent = draft.plus; $('p-pveg').textContent = draft.veg;
    $('p-plus-more').disabled = draft.plus >= L.MAX_PLUS;
    $('p-pveg-less').disabled = draft.veg <= 0; $('p-pveg-more').disabled = draft.veg >= draft.plus;
  }

  // ---- Expenses ----
  function openGasto(id) {
    const g = id ? gasto(id) : null;
    editing = g ? g.id : null;
    $('t-gasto').textContent = g ? 'Editar gasto' : 'Nuevo gasto';
    $('g-desc').value = g ? g.nombre : '';
    $('g-price').value = g ? L.priceInput(g.precio) : '';
    $('g-carne').checked = !!(g && g.esCarne);
    const host = doc.state.personas.find((p) => p.soyYo);
    patch($('g-payer'), `<option value="">${host ? esc(label(host)) + ' (vos)' : 'Vos'}</option>`
      + doc.state.personas.filter((p) => !p.soyYo).map((p) => `<option value="${esc(p.id)}">${esc(label(p))}</option>`).join(''));
    $('g-payer').value = g && persona(g.paidBy) && !persona(g.paidBy).soyYo ? g.paidBy : '';
    $('g-delete').hidden = !g;
    $('g-another').hidden = !!g;
    previewPrice();
    open('d-gasto');
    $('g-desc').focus();
  }
  function previewPrice() {
    const n = L.parsePrice($('g-price').value);
    $('g-preview').textContent = n === null ? 'No entiendo ese precio. Ejemplo: 45.000 o 45.000,50' : n === '' ? '' : 'Se guarda como ' + fmt(n);
    return n;
  }

  // ---- Asado name, date (dd/mm/yyyy, weeks start on Monday), time and place ----
  const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
  const iso = (y, m, d) => y + '-' + String(m + 1).padStart(2, '0') + '-' + String(d).padStart(2, '0');
  const today = () => { const t = new Date(); return iso(t.getFullYear(), t.getMonth(), t.getDate()); };
  let calDate = null, calYear = 2026, calMonth = 0, asadoIsNew = true;

  function setDate(value) {
    calDate = value || null;
    $('cal-toggle').textContent = calDate ? calDate.split('-').reverse().join('/') : 'Sin fecha';
    $('cal').hidden = true;
    $('cal-toggle').setAttribute('aria-expanded', 'false');
  }
  function renderCal() {
    const first = new Date(calYear, calMonth, 1);
    calYear = first.getFullYear(); calMonth = first.getMonth();   // normalizes month -1 and 12
    const days = new Date(calYear, calMonth + 1, 0).getDate();
    patch($('cal'), `<div class="cal-head"><button type="button" data-do="cal-move" data-n="-1" aria-label="Mes anterior">‹</button>
        <span aria-live="polite">${MONTHS[calMonth]} ${calYear}</span><button type="button" data-do="cal-move" data-n="1" aria-label="Mes siguiente">›</button></div>
      <div class="cal-grid">${['L', 'M', 'M', 'J', 'V', 'S', 'D'].map((d) => `<span>${d}</span>`).join('')}${'<span></span>'.repeat((first.getDay() + 6) % 7)}${
        Array.from({ length: days }, (_, i) => {
          const v = iso(calYear, calMonth, i + 1);
          return `<button type="button" data-do="cal-pick" data-day="${v}" class="${v === today() ? 'today' : ''}" aria-pressed="${v === calDate}" aria-label="${i + 1} de ${MONTHS[calMonth]} de ${calYear}">${i + 1}</button>`;
        }).join('')}</div>
      <div class="actions"><button type="button" class="btn" data-do="cal-pick" data-day="${today()}">Hoy</button>
        <button type="button" class="btn push" data-do="cal-pick" data-day="">Sin fecha</button></div>`);
  }
  function openAsadoDialog(isNew) {
    asadoIsNew = isNew;
    $('t-asado').textContent = isNew ? 'Nuevo asado' : 'Editar asado';
    $('asado-name').value = isNew ? '' : doc.meta.name;
    $('asado-error').textContent = '';
    $('asado-delete').hidden = isNew;
    setDate(isNew ? null : doc.meta.event_date);
    $('asado-time').value = isNew ? '' : doc.meta.event_time || '';
    renderPlaceOptions(isNew ? null : doc.meta.place_id);
    open('d-asado');
    $('asado-name').focus();
  }

  // ---- Importing the no-server asado ----
  const localAsado = () => {
    const s = store.json(LOCAL_KEY);
    return s && Array.isArray(s.gastos) && Array.isArray(s.personas) && (s.gastos.length || s.personas.length) ? s : null;
  };
  // Fresh ids (so importing can never clash) with "who paid" carried over.
  function cleanLocal(s) {
    const ids = new Map(s.personas.map((p) => [p.id, L.uid()]));
    return L.upgradePayments({
      personas: s.personas.map((p) => ({
        id: ids.get(p.id), personId: null, nombre: String(p.nombre || '').slice(0, 200), comeCarne: p.comeCarne !== false,
        pagado: !!p.pagado, saldado: typeof p.saldado === 'number' ? p.saldado : null, soyYo: !!p.soyYo,
        plus: p.plus || 0, plusVeg: p.plusVeg || 0, plusPlaces: p.plusPlaces || 0,
      })),
      gastos: s.gastos.map((g) => ({
        id: L.uid(), nombre: String(g.nombre || '').slice(0, 200), precio: Math.max(0, Number(g.precio) || 0),
        esCarne: !!g.esCarne, paidBy: ids.get(g.paidBy) || '',
      })),
      pagos: (Array.isArray(s.pagos) ? s.pagos : []).map((m) => {
        const from = ids.get(m.from) || '', to = ids.get(m.to) || '';
        return { id: from + '>' + to, from, to, monto: Math.max(0, Number(m.monto) || 0) };
      }).filter((m) => m.monto && m.from !== m.to),
    });
  }

  // ---------------------------------------------------------------------------
  // Actions
  // ---------------------------------------------------------------------------
  const clicks = {
    section: (d) => { if (d.section === 'personas') loadRoster(); if (d.section === 'lugares') loadPlaces(); showSection(d.section); },
    tab: (d) => { showTab(d.tab); renderNumbers(); window.scrollTo(0, 0); },
    reboot: () => boot(),
    close: (d, el) => el.closest('dialog').close(),
    'confirm-yes': () => reply(true),
    'confirm-no': () => reply(false),

    count: (d) => count(Number(d.n)),
    'count-step': (d) => count(L.headcount(doc.state) + Number(d.n)),
    veg: (d) => { if (L.shiftNoMeat(doc.state, Number(d.n))) { changed(); render(); } },
    grams: (d) => grams(Number(d.n)),
    'meat-for-all': () => { doc.state.gastos.forEach((g) => { g.esCarne = false; }); changed(); render(); },

    'persona-edit': (d) => {
      const p = persona(d.id);
      editing = p.id;
      $('t-persona').textContent = label(p);
      $('p-name').value = L.isUnnamed(p) ? '' : p.nombre;
      $('p-name').placeholder = label(p);
      draft = { rsvp: p.rsvp || null, meat: p.comeCarne, plus: p.plus || 0, veg: p.plusVeg || 0 };
      opened = { ...draft };
      paintPersona();
      $('p-save').checked = false;
      open('d-persona');
      showPersonaExtras(p);
      if (L.isUnnamed(p)) $('p-name').focus();
    },
    link: () => openPicker(editing),
    // Tapping the chosen answer again goes back to "no answer".
    'p-rsvp': (d) => { draft.rsvp = draft.rsvp === d.v ? null : d.v; paintPersona(); },
    'p-meat': (d) => { draft.meat = d.v === 'yes'; paintPersona(); },
    'p-plus': (d) => {
      draft.plus = Math.max(0, Math.min(L.MAX_PLUS, draft.plus + Number(d.n)));
      draft.veg = Math.min(draft.veg, draft.plus);
      paintPersona();
      // The row can't take the focus until it starts to show.
      if (d.n === '1' && draft.plus === 1) setTimeout(() => $('p-plus-more').focus({ preventScroll: true }), 60);
      if (!draft.plus) $('p-bring').focus({ preventScroll: true });
    },
    'p-pveg': (d) => { draft.veg = Math.max(0, Math.min(draft.plus, draft.veg + Number(d.n))); paintPersona(); },
    'persona-copy': async (d, el) => {
      const link = linkOf(invites.people[d.id].key);
      try { await navigator.clipboard.writeText(link); } catch (e) { notice('Copiá este link: ' + link); return; }
      el.textContent = 'Link copiado ✓';
      setTimeout(() => { el.textContent = 'Copiar su link'; }, 2500);
    },
    'persona-delete': async () => {
      const p = persona(editing);
      if (!p || p.soyYo || !(await ask('¿Borrar a ' + label(p) + '?'))) return;
      doc.state.pagos = doc.state.pagos.filter((m) => m.from !== p.id && m.to !== p.id);
      doc.state.personas = doc.state.personas.filter((x) => x.id !== p.id);
      doc.state.gastos.forEach((g) => { if (g.paidBy === p.id) g.paidBy = ''; });
      changed(); render(); close('d-persona');
    },
    picker: () => openPicker(null),
    pick: (d) => {
      const r = roster.find((x) => x.id === d.id);
      if (linking) linkPersona(r); else place((p) => linkTo(p, r));
    },
    'pick-new': pickNew,

    'gasto-new': () => openGasto(null),
    'gasto-edit': (d) => openGasto(d.id),
    'gasto-delete': async () => {
      if (!(await ask('¿Borrar este gasto?'))) return;
      doc.state.gastos = doc.state.gastos.filter((g) => g.id !== editing);
      changed(); render(); close('d-gasto');
    },

    pay: (d) => {
      const t = L.split(doc.state).transfers.find((x) => x.from === d.from && x.to === d.to);
      if (!t) return;
      L.addPago(doc.state, t.from, t.to, t.amount);
      changed(); render();
    },
    unpay: (d) => {
      doc.state.pagos = doc.state.pagos.filter((m) => m.from !== d.from || m.to !== d.to);
      changed(); render();
    },

    invite: () => {
      open('d-invite');
      renderInvites();
      loadInvites();
      if (!doc.dirty) refresh();
    },
    // The tap itself opens WhatsApp (it is a link); this only remembers it.
    'invite-sent': (d) => {
      const what = doc.meta.closed ? 'billed' : 'sent';
      invites.people[d.id][what] = true;
      api('POST', asadoPath(doc.id) + '/invites/sent', { participant_id: d.id, what }, { keepalive: true }).catch(() => {});
      setTimeout(() => { showInvites(); if ($('d-phone').open) close('d-phone'); }, 300);
    },
    'invite-copy': async (d, el) => {
      const link = linkOf(invites.group);
      try { await navigator.clipboard.writeText(link); } catch (e) { notice('Copiá este link: ' + link); return; }
      el.textContent = 'Link copiado ✓';
      setTimeout(() => { el.textContent = 'Copiar link'; }, 2500);
    },
    'invite-share': async () => {
      const text = L.inviteText('', metaFor(), linkOf(invites.group));
      if (navigator.share) {
        try { await navigator.share({ text }); return; } catch (e) { if (e.name === 'AbortError') return; }
      }
      try { await navigator.clipboard.writeText(text); notice('Mensaje copiado. Pegalo en el grupo.'); }
      catch (e) { notice('Copiá este link: ' + linkOf(invites.group)); }
    },
    'invite-reset': async () => {
      if (await ask('¿Cambiar el link del grupo? El anterior deja de funcionar. Los que ya eligieron su nombre no pierden nada.', { yes: 'Cambiar' })) await resetLink(null);
    },
    phone: (d) => openPhone(persona(d.id)),
    'phone-pick': async (d) => {
      const box = $(d.to), error = $(d.to + '-error');
      try {
        const [c] = await navigator.contacts.select(['tel']);
        if (c && c.tel && c.tel[0]) { box.value = c.tel[0]; error.textContent = L.parsePhone(c.tel[0]) ? '' : 'Agregale el código de país adelante.'; }
      } catch (e) { error.textContent = 'No se pudieron abrir los contactos.'; }
    },
    'phone-reset': async () => {
      const id = phoneFor;
      if (!(await ask('¿Cambiar el link de ' + label(persona(id)) + '? El anterior deja de funcionar y hay que mandarle el nuevo.', { yes: 'Cambiar' }))) return;
      if (await resetLink(id)) close('d-phone');
    },
    'close-asado': () => {
      const guests = doc.state.personas.filter((p) => !p.soyYo);
      const silent = guests.some((p) => p.rsvp) ? guests.filter((p) => !p.rsvp) : [];
      patch($('close-list'), silent.length ? `<p>No respondieron. Destildá a quien no vino:</p>${silent.map((p) =>
        `<label class="check" id="cl-${esc(p.id)}"><input type="checkbox" value="${esc(p.id)}" checked> ${esc(label(p) + plusTag(p))}</label>`).join('')}` : '');
      $('close-list').querySelectorAll('input').forEach((el) => { el.checked = true; });
      open('d-close');
    },
    reopen: async () => {
      if (!(await ask('¿Reabrir el asado? Los invitados van a poder cambiar sus gastos otra vez.', { yes: 'Reabrir' }))) return;
      doc.meta.closed = false;
      addMyself(doc);
      changed(); render(); flush();
    },

    settings: () => {
      document.querySelectorAll('input[name="theme"]').forEach((r) => { r.checked = r.value === window.AsadoTheme.current; });
      $('import-box').hidden = mode === 'local' || !localAsado();
      open('d-settings');
    },
    contact: (d) => openContact(d.id, d.name),
    'roster-filter': (d) => {
      if (filters.has(d.k)) filters.delete(d.k); else filters.add(d.k);
      if (filters.has(d.k) && d.k === 'meat') filters.delete('veg');
      if (filters.has(d.k) && d.k === 'veg') filters.delete('meat');
      renderRoster();
    },
    'contact-delete': async () => {
      const id = contact, r = roster.find((x) => x.id === id);
      if (!r || !(await ask('¿Borrar a ' + fullName(r) + ' de tus personas? Sigue en los asados donde ya está.'))) return;
      try { await api('DELETE', '/api/people/' + encodeURIComponent(id)); } catch (e) { if (e.status !== 401) rosterFailed(); return; }
      close('d-contact');
      roster = roster.filter((x) => x.id !== id);
      renderRoster();
      if (doc && doc.state.personas.some((p) => p.personId === id)) {
        doc.state.personas.forEach((p) => { if (p.personId === id) p.personId = null; });
        changed();
      }
    },
    place: (d) => openPlace(d.id),
    address: (d) => { $('pl-address').value = d.address; clearSearch('Revisá que la altura esté bien.'); $('pl-address').focus(); },
    'place-delete': async () => {
      const id = placeId, x = places.find((y) => y.id === id);
      if (!x || !(await ask('¿Borrar “' + x.name + '”? Los asados que lo usan quedan sin lugar.'))) return;
      try { await api('DELETE', '/api/places/' + encodeURIComponent(id)); } catch (e) { if (e.status !== 401) rosterFailed(); return; }
      close('d-place');
      places = places.filter((y) => y.id !== id);
      if (doc && doc.meta.place_id === id) { doc.meta.place_id = null; changed(); }
      keepPlaces();
    },
    import: async (d, el) => {
      const local = localAsado();
      if (!local) return;
      el.disabled = true;
      const id = L.uid();
      try {
        const imported = { id, version: 0, state: cleanLocal(local), meta: { name: 'Importado', event_date: null, grams: defaultGrams() } };
        await api('POST', '/api/asados', { id, ...imported.meta });
        try { await api('PUT', asadoPath(id), toApi(imported)); }
        catch (e) { await api('DELETE', asadoPath(id)).catch(() => {}); throw e; }
        store.set(LOCAL_KEY + '-importado', store.get(LOCAL_KEY));   // kept as a backup, not offered again
        store.del(LOCAL_KEY);
        close('d-settings');
        await openAsado(id);
      } catch (e) {
        if (e.status !== 401) notice('No se pudo importar. Tus datos siguen en este navegador.');
      } finally { el.disabled = false; }
    },
    empty: async () => {
      if (!(await ask('¿Borrar todos los gastos y la gente de este asado?', { yes: 'Vaciar' }))) return;
      doc.state = { gastos: [], personas: [], pagos: [] };
      doc.meta.closed = false;
      addMyself(doc);
      changed(); showTab('gente'); render(); close('d-settings');
    },
    logout: async () => {
      const saved = await flush();
      if (!saved && !(await ask('Hay cambios que todavía no llegaron al servidor y se perderían. ¿Cerrar sesión igual?', { yes: 'Cerrar sesión' }))) return;
      try { await api('POST', '/api/logout', {}); } catch (e) { notice('Sin conexión: no se pudo cerrar la sesión.'); return; }
      clearTimeout(timer);
      store.keys().filter((k) => k.startsWith(CACHE) || k === LIST_KEY || k === CURRENT_KEY || k === PLACES_KEY).forEach((k) => store.del(k));
      doc = null; asados = []; roster = [];
      location.reload();
    },

    // Shown right away with what is known here, then with what other devices added.
    'asado-list': async () => {
      renderAsados();
      open('d-list');
      try { asados = await api('GET', '/api/asados'); } catch (e) { return; }
      if (doc) renderHeader();
    },
    'asado-open': async (d) => {
      close('d-list');
      if (d.id !== doc.id) { await openAsado(d.id); window.scrollTo(0, 0); }
    },
    'asado-new': () => { if ($('d-list').open) close('d-list'); openAsadoDialog(true); },
    'asado-edit': () => openAsadoDialog(false),
    'asado-delete': async () => {
      const d = doc;
      if (!(await ask('¿Borrar “' + d.meta.name + '”? No se puede deshacer.', { yes: 'Borrar asado' }))) return;
      clearTimeout(timer);
      if (d.pushing) await d.pushing.catch(() => {});
      try { await api('DELETE', asadoPath(d.id)); } catch (e) { if (e.status !== 401) notice('No se pudo borrar. Revisá la conexión.'); return; }
      d.dirty = false;
      store.del(CACHE + d.id);
      asados = asados.filter((a) => a.id !== d.id);
      doc = null;
      close('d-asado');
      await openFirst();
    },
    'cal-toggle': () => {
      const show = $('cal').hidden;
      if (show) { const [y, m] = (calDate || today()).split('-').map(Number); calYear = y; calMonth = m - 1; renderCal(); }
      $('cal').hidden = !show;
      $('cal-toggle').setAttribute('aria-expanded', String(show));
    },
    'cal-move': (d) => { calMonth += Number(d.n); renderCal(); $('cal').querySelector(`[data-n="${d.n}"]`).focus(); },
    'cal-pick': (d) => { setDate(d.day); $('cal-toggle').focus(); },
  };

  function count(n) {
    if (n < 1) return;       // you are always there
    const left = L.setCount(doc.state, n);
    changed(); render();
    if (left > 0 && n >= 0) notice('Los que quedan tienen nombre, pagaron algo o ya saldaron. Para sacar a alguien, tocá su nombre.');
  }
  function grams(n) {
    if (!(n > 0 && n <= 5000)) { renderNumbers(); return; }
    doc.meta.grams = Math.round(n);
    store.set(GRAMS_KEY, String(doc.meta.grams));
    changed(); renderNumbers();
  }

  const inputs = {
    price: previewPrice,
    picker: renderPicker,
    address: searchAddress,
    roster: renderRoster,
    'contact-name': renderAlike,
  };

  const changes = {
    grams: (d, el) => grams(parseInt(el.value, 10)),
    'asado-place': (d, el) => {
      if (el.value !== '+') { placeBefore = el.value; return; }
      el.value = placeBefore;
      openPlace(null, true);
    },
    theme: (d, el) => window.AsadoTheme.set(el.value),
  };

  const submits = {
    login: async (form, button) => {
      $('login-error').textContent = '';
      button.disabled = true;
      try {
        await api('POST', '/api/login', { password: $('login-pass').value });
        $('login-pass').value = '';
        if (doc) { view('app'); await flush(); loadRoster(); } else await boot();
      } catch (e) {
        $('login-error').textContent = e.status === 401 ? 'Esa contraseña no es.'
          : e.status === 429 ? 'Demasiados intentos. Esperá 15 minutos.' : 'No se pudo conectar. Probá de nuevo.';
        $('login-pass').select();
      } finally { button.disabled = false; }
    },
    'asado-save': async (form, button) => {
      const name = $('asado-name').value.trim();
      if (!name) { $('asado-error').textContent = 'Poné un nombre.'; return; }
      if (!asadoIsNew) {
        doc.meta.name = name; doc.meta.event_date = calDate;
        doc.meta.event_time = $('asado-time').value || null; doc.meta.place_id = $('asado-place').value || null;
        changed(); render(); close('d-asado');
        return;
      }
      button.disabled = true;
      try { await createAsado(name, { date: calDate, time: $('asado-time').value || null, place: $('asado-place').value || null }); close('d-asado'); }
      catch (e) { $('asado-error').textContent = 'No se pudo crear. Revisá la conexión.'; }
      finally { button.disabled = false; }
    },
    'gasto-save': (form, button) => {
      const precio = previewPrice();
      if (precio === null) { $('g-price').focus(); return; }
      const values = { nombre: $('g-desc').value.trim(), precio: precio || 0, esCarne: $('g-carne').checked, paidBy: $('g-payer').value };
      const g = editing && gasto(editing);
      if (g) Object.assign(g, values);
      else if (values.nombre || values.precio) doc.state.gastos.push({ id: L.uid(), ...values });
      changed(); render();
      if (button.value === 'another') openGasto(null); else close('d-gasto');
    },
    'persona-save': async () => {
      const p = persona(editing);
      close('d-persona');
      if (!p) return;
      const wasLinked = p.personId, typed = $('p-name').value;
      const renamed = typed.trim() !== (L.isUnnamed(p) ? '' : p.nombre);
      if (renamed && autoSaved.has(wasLinked)) nameAndSave(p, typed); else if (renamed) rename(p, typed);
      // Only what was changed here: the guest may have answered meanwhile. A link made just
      // now brings the saved meat preference, unless it was chosen here too.
      if (draft.meat !== opened.meat) p.comeCarne = draft.meat;
      if (draft.rsvp !== opened.rsvp) p.rsvp = draft.rsvp;
      if (draft.plus !== opened.plus) L.setPlus(doc.state, p, draft.plus);
      if (draft.veg !== opened.veg) p.plusVeg = Math.min(draft.veg, p.plus || 0);
      follow(p);
      changed(); render();
      if (renamed) autoSave(p.id);
      else if ($('p-save').checked && !p.personId && !L.isUnnamed(p)) {
        const id = p.id;
        try {
          const r = await addToRoster(p.nombre, p.comeCarne);
          const now = persona(id);
          if (now) { now.personId = r.id; changed(); }
        } catch (e) { if (e.status !== 401) rosterFailed(); }
      }
    },
    'close-asado': () => {
      $('close-list').querySelectorAll('input').forEach((el) => { const p = persona(el.value); if (p) p.rsvp = el.checked ? 'yes' : 'no'; });
      doc.meta.closed = true;
      changed(); render(); close('d-close'); flush();
      window.scrollTo(0, document.body.scrollHeight);
    },
    'phone-save': async () => {
      const phone = L.parsePhone($('phone').value);
      if (phone === null) { $('phone-error').textContent = 'Escribilo con el código de país, por ejemplo +54 9 11 2345 6789.'; $('phone').focus(); return; }
      const p = persona(phoneFor);
      if (!p) return;
      const owner = phone && roster.find((r) => r.id !== p.personId && r.phone === phone);
      if (owner) { $('phone-error').textContent = 'Ese número ya es de ' + fullName(owner) + '. Si es la misma persona, usá “Vincular con mis personas”.'; return; }
      let id = roster.some((r) => r.id === p.personId) ? p.personId : null;
      if (!id) {
        try { id = (await addToRoster(p.nombre, p.comeCarne)).id; } catch (e) { if (e.status !== 401) rosterFailed(); return; }
        p.personId = id;
        changed();
      }
      if (!(await editRoster(id, { phone }))) return;
      close('d-phone');
      showInvites();
      if ($('d-persona').open) renderPersonaLink();      // the number may have saved them
    },
    'picker-enter': () => {
      const first = $('picker-list').querySelector('button:not(:disabled)');
      if ($('picker-q').value.trim() && first) first.click();
    },
    'contact-save': async (form, button) => {
      const full = $('c-name').value.trim(), come_carne = $('c-meat').checked, phone = L.parsePhone($('c-phone').value);
      const fail = (text, box) => { $('c-phone-error').textContent = text; $(box).focus(); };
      if (!full) return fail('Poné un nombre.', 'c-name');
      if (phone === null) return fail('Escribilo con el código de país, por ejemplo +54 9 11 2345 6789.', 'c-phone');
      button.disabled = true;
      try {
        await loadRoster();          // someone may have been added on another device
        if (roster.some((r) => r.id !== contact && L.sameName(fullName(r), full))) return fail('Ya tenés a alguien con ese nombre. Si es otra persona, agregale el apellido.', 'c-name');
        const owner = phone && roster.find((r) => r.id !== contact && r.phone === phone);
        if (owner) return fail('Ese número ya es de ' + fullName(owner) + '.', 'c-phone');
        const id = contact || (await addToRoster(full, come_carne)).id;
        contact = id;                // a retry edits the same one
        if (!(await editRoster(id, { ...names(full), come_carne, phone }))) return;
        close('d-contact');
        if (doc && addMyself(doc)) changed();      // your own name may have changed
        if (doc) render();
      } catch (e) { if (e.status !== 401) rosterFailed(); } finally { button.disabled = false; }
    },
    'place-save': async (form, button) => {
      const next = { name: $('pl-name').value.trim(), address: $('pl-address').value.trim() };
      if (!next.name) { $('pl-error').textContent = 'Poné un nombre.'; $('pl-name').focus(); return; }
      button.disabled = true;
      try {
        const known = places.find((x) => x.id === placeId);
        if (known) { await api('PUT', '/api/places/' + encodeURIComponent(known.id), next); Object.assign(known, next); }
        else {
          const x = { id: L.uid(), ...next };
          await api('POST', '/api/places', x);
          places.push(x);
          if (placeFor) renderPlaceOptions(x.id);
        }
        close('d-place');
        keepPlaces();
      } catch (e) { if (e.status !== 401) $('pl-error').textContent = 'No se pudo guardar. Revisá la conexión.'; } finally { button.disabled = false; }
    },
  };

  document.addEventListener('click', (e) => {
    if (e.target.tagName === 'DIALOG') {          // the backdrop
      const box = e.target.getBoundingClientRect();
      if (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom) e.target.close();
      return;
    }
    const el = e.target.closest('[data-do]');
    if (el) clicks[el.dataset.do](el.dataset, el);
  });
  document.addEventListener('input', (e) => { const f = inputs[e.target.dataset.input]; if (f) f(e.target.dataset, e.target); });
  document.addEventListener('change', (e) => { const f = changes[e.target.dataset.change]; if (f) f(e.target.dataset, e.target); });
  document.addEventListener('submit', (e) => {
    e.preventDefault();
    // Enter in a text box submits with the form's main button, not "Guardar y otro".
    const main = e.target.querySelector('.btn.primary') || e.target.querySelector('button');
    submits[e.target.dataset.submit](e.target, byEnter ? main : e.submitter || main);
  });
  let byEnter = false;
  document.addEventListener('keydown', (e) => {
    byEnter = e.key === 'Enter' && e.target.tagName === 'INPUT';
  }, true);
  document.addEventListener('pointerdown', () => { byEnter = false; }, true);

  // ---------------------------------------------------------------------------
  // Leaving, coming back, and starting
  // ---------------------------------------------------------------------------
  window.addEventListener('pagehide', () => {
    if (mode !== 'server' || !doc || !doc.dirty) return;
    // Best effort; the copy on this device is retried next time in any case.
    api('PUT', asadoPath(doc.id), toApi(doc), { keepalive: true }).catch(() => {});
  });
  // The installed app has no reload button and can stay open for days, so coming back to it
  // also loads a newer version of the page. Never in the middle of typing or with changes
  // the server doesn't have yet.
  let loadedFiles = null;
  async function filesNow() {
    const tags = await Promise.all(['/', '/app.js', '/logic.js', '/styles.css'].map(async (f) => {
      const r = await fetch(f, { method: 'HEAD', cache: 'no-store' });
      if (!r.ok || !r.headers.get('etag')) throw new Error('unknown');
      return r.headers.get('etag');
    }));
    return tags.join();
  }
  async function updateApp() {
    if (mode !== 'server') return;
    const now = await filesNow().catch(() => null);
    if (!now) return;
    if (!loadedFiles) { loadedFiles = now; return; }
    const busy = (doc && (doc.dirty || doc.pushing)) || document.querySelector('dialog[open]') || /^(INPUT|SELECT)$/.test(document.activeElement.tagName);
    if (now !== loadedFiles && !busy) location.reload();
  }
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState !== 'visible') return;
    await refresh();
    updateApp();
  });
  // While the app is open, guests' answers show up on their own.
  setInterval(() => { if (document.visibilityState === 'visible' && doc && !doc.dirty) refresh(); }, 30000);
  window.addEventListener('online', async () => {
    if (document.body.dataset.view === 'offline') { boot(); return; }
    await refresh();
    pushOthers();
  });

  function showLogin(note) {
    if (note) $('login-note').textContent = note;
    document.querySelectorAll('dialog[open]').forEach((d) => d.close());
    view('login');
    $('login-pass').focus();
  }

  function startLocal() {
    mode = document.body.dataset.mode = 'local';
    showSection('asado');
    const s = store.json(LOCAL_KEY) || {};
    const meta = { name: 'Asado', event_date: null, grams: (s.meta && s.meta.grams) || defaultGrams() };
    doc = { id: 'local', version: 0, dirty: false, rev: 0, meta, state: cleanLocal({ gastos: s.gastos || [], personas: s.personas || [], pagos: s.pagos }) };
    organize();
    showTab('gente');
    render();
    view('app');
  }

  async function boot() {
    view('loading');
    document.body.dataset.mode = 'server';
    showSection('asado');
    store.del('asado-api-config');         // older versions kept the access token here
    if (location.protocol === 'file:') { startLocal(); return; }
    const last = store.get(CURRENT_KEY);
    try {
      const session = await api('GET', '/api/session');
      if (!session || session.app !== 'asado') { startLocal(); return; }
      // Right after an update the page can be here before the new server is up.
      if (!(session.version >= API_VERSION)) { setTimeout(boot, 4000); return; }
      if (!session.signedIn) { showLogin(); return; }
      asados = L.sortAsados(await api('GET', '/api/asados'));
    } catch (e) {
      if (e.status === 401) return;
      if (!e.offline) { startLocal(); return; }
      asados = store.json(LIST_KEY) || [];
      const cached = last && recall(last);
      if (!cached) { view('offline'); return; }
      doc = cached;
      showTab('gente');
      render();
      status('error', 'Sin conexión, copia guardada');
      view('app');
      timer = setTimeout(flush, 5000);
      return;
    }
    await Promise.all([loadRoster(), loadPlaces()]);      // you and the place are part of the asado
    if (!(asados.some((a) => a.id === last) && await openAsado(last))) await openFirst();
    if (document.body.dataset.view === 'loading' && doc) view('app');
    pushOthers();
  }

  boot().then(updateApp);
})();
