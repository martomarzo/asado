// The page behind an invite link. The key is the part after #, which browsers never send
// in the address; it goes to the server in a header.
(function () {
  'use strict';
  const L = window.Asado;
  const { esc, fmt } = L;
  const $ = (id) => document.getElementById(id);
  const view = (name) => { document.body.dataset.view = name; };
  const MINE = 'asado-invitado-';      // group key -> this person's own key, on this device
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* the address keeps it too */ } },
    del(k) { try { localStorage.removeItem(k); } catch (e) { /* nothing to do */ } },
  };

  let key = '', data = null, said = '', failed = '';
  let editing = null;      // id of the gasto in the dialog
  let picked = null;       // { id, name } or { name } waiting for "Sí, soy yo"

  async function api(method, path, body) {
    let res;
    try {
      res = await fetch('/api/invite' + path, {
        method, cache: 'no-store', credentials: 'omit',
        headers: { 'X-Invite': key, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body && JSON.stringify(body),
      });
    } catch (e) { throw Object.assign(new Error('offline'), { code: 'offline' }); }
    const json = await res.json().catch(() => null);
    if (!res.ok || !json) throw Object.assign(new Error('failed'), { code: (json && json.error) || 'offline', status: res.status });
    return json;
  }
  const explain = (e) => ({
    closed: 'El asado ya se cerró y no se puede cambiar nada.',
    taken: 'Alguien ya eligió ese nombre. Si sos vos, pedile tu link a quien te invitó.',
    name_exists: 'Ese nombre ya está en la lista: elegilo arriba, o agregá tu apellido si sos otra persona.',
    bad_name: 'Poné tu nombre.',
    full: 'No entra nada más. Avisale a quien te invitó.',
    too_many_attempts: 'Demasiados cambios seguidos. Esperá unos minutos.',
  }[e.code] || 'No se pudo guardar. Revisá la conexión y probá de nuevo.');

  function problem(title, text, retry) {
    $('problem-title').textContent = title;
    $('problem-text').textContent = text;
    $('problem-retry').hidden = !retry;
    document.querySelectorAll('dialog[open]').forEach((d) => d.close());
    view('problem');
  }

  async function start() {
    const linked = location.hash.slice(1);
    if (!/^[0-9a-f]{32}$/.test(linked)) {
      problem('Falta el link', 'Abrí esta página desde el mensaje que te mandaron.', false);
      return;
    }
    if (document.body.dataset.view !== 'guest') view('loading');
    for (const k of [store.get(MINE + linked), linked]) {
      if (!k) continue;
      key = k;
      try {
        data = await api('GET', '');
        real = data.me ? { ...data.me } : null;
        failed = '';
        render();
        view('guest');
        return;
      } catch (e) {
        if (e.code === 'bad_link' && k !== linked) { store.del(MINE + linked); continue; }   // changed by the host
        if (e.code === 'bad_link') problem('Este link ya no funciona', 'Pedile uno nuevo a quien te invitó.', false);
        else if (e.code === 'too_many_attempts') problem('Demasiados intentos', explain(e), true);
        else problem('Sin conexión', 'No se pudo cargar el asado.', true);
        return;
      }
    }
  }

  // ---- Drawing ----
  // The page is only rebuilt when its contents change; the message line is updated apart, so
  // that saving doesn't cut short the rows that are opening.
  let drawn = '';
  function render() {
    const a = data.asado;
    const when = [a.event_date && L.longDate(a.event_date), a.event_time && a.event_time + ' hs'].filter(Boolean).join(', ');
    const html = `<h1>${esc(a.name)}</h1>${when ? `<p class="when">${esc(when)}</p>` : ''}${a.place ? placeHtml(a.place) : ''}
      ${data.kind === 'group' ? groupHtml(a) : personHtml(a)}`;
    if (html !== drawn) {
      const focus = document.activeElement && document.activeElement.id;
      const was = Object.fromEntries([...document.querySelectorAll('#guest .fold')].map((f) => [f.id, f.dataset.open]));
      $('guest').innerHTML = html;
      drawn = html;
      // Start from how each row was, so that opening and closing is animated.
      const moved = [...document.querySelectorAll('#guest .fold')].filter((f) => was[f.id] && was[f.id] !== f.dataset.open);
      moved.forEach((f) => { f.dataset.open = was[f.id]; });
      if (moved.length) { void $('guest').offsetHeight; moved.forEach((f) => { f.dataset.open = String(was[f.id] !== 'true'); }); }
      const next = { bring: 'plus-more', 'plus-less': 'bring' }[focus];
      const to = [focus, next].map((id) => id && $(id)).find((el) => el && !el.disabled && !el.closest('.fold[data-open="false"]'));
      // A row that is just opening can't take the focus until it starts to show.
      if (to && moved.some((f) => f.contains(to))) setTimeout(() => { if (to.isConnected) to.focus({ preventScroll: true }); }, 60);
      else if (to) to.focus({ preventScroll: true });
    }
    if ($('said')) {
      $('said').textContent = failed || said || answered();
      $('said').className = 'said ' + (failed ? 'error' : 'hint');
    }
    document.title = a.name;
  }
  function answered() {
    const { rsvp, plus } = data.me;
    if (rsvp === 'no') return 'Listo, avisado. Si cambiás de idea, tocá “Voy”.';
    if (rsvp !== 'yes') return '';
    return plus ? `Listo, contamos con ustedes ${plus + 1}. La cuenta te llega por los ${plus + 1}.` : 'Listo, contamos con vos.';
  }

  function placeHtml(p) {
    return `<p class="when"><b>${esc(p.name)}</b>${p.address ? `<br>${esc(p.address)}<br><a href="${esc(L.mapLink(p.address))}" target="_blank" rel="noopener noreferrer">Ver en el mapa</a>` : ''}</p>`;
  }

  function groupHtml(a) {
    if (a.closed) return '<h2>Ya se cerró</h2><p>Para ver tu cuenta, abrí el link que te mandó quien te invitó.</p>';
    return `<h2>¿Quién sos?</h2>
      ${data.people.map((p) => `<button class="row" id="who-${esc(p.id)}" data-do="who" data-id="${esc(p.id)}" ${p.taken ? 'disabled' : ''}>
        <span class="grow">${esc(p.name)}</span>${p.taken ? '<small>ya entró</small>' : ''}</button>`).join('')}
      <h2>${data.people.length ? '¿No estás en la lista?' : 'Agregate a la lista'}</h2>
      <form class="inline" data-submit="add">
        <input type="text" id="new-name" maxlength="80" placeholder="Tu nombre" aria-label="Tu nombre" autocomplete="name">
        <button class="btn primary">Agregarme</button></form>
      <p class="error" id="add-error" role="alert"></p>`;
  }

  function billHtml(b) {
    const text = fmt(Math.abs(b.balance));
    const title = b.balance > L.CENT ? 'Tenés que pagar' : b.balance < -L.CENT ? 'Te tienen que pagar' : 'Estás a mano';
    const moves = b.pay.length ? ['Pagale a', b.pay] : ['Te paga', b.get];
    return `<div class="sum" role="status"><span>${title}</span><b class="${text.length > 8 ? 'long' : ''}">${b.balance ? esc(text) : '✓'}</b></div>
      ${moves[1].map((m) => `<div class="row"><span class="grow"><small>${moves[0]}</small>${esc(m.name)}</span><span class="num">${esc(fmt(m.amount))}</span></div>`).join('')}
      <dl><dt>Te toca${b.heads > 1 ? ` (son ${b.heads})` : ''}</dt><dd>${esc(fmt(b.share))}</dd>
        ${b.put ? `<dt>Gastaste</dt><dd>${esc(fmt(b.put))}</dd>` : ''}
        ${b.settled > 0 ? `<dt>Ya pagaste</dt><dd>${esc(fmt(b.settled))}</dd>` : b.settled < 0 ? `<dt>Ya te pagaron</dt><dd>${esc(fmt(-b.settled))}</dd>` : ''}</dl>`;
  }

  function personHtml(a) {
    const { me, expenses, going, bill } = data;
    const option = (id, on, text) => `<button id="${id}" data-do="${id}" aria-pressed="${on}">${text}</button>`;
    const plus = me.plus || 0, veg = me.plus_veg || 0;
    const step = (id, text, n, less, more, max) => `<div class="row"><span class="grow">${text}</span><span class="stepper">
      <button class="toggle" id="${id}-less" data-do="${id}" data-n="-1" aria-label="${less}" ${n <= 0 ? 'disabled' : ''}>−</button><b>${n}</b>
      <button class="toggle" id="${id}-more" data-do="${id}" data-n="1" aria-label="${more}" ${n >= max ? 'disabled' : ''}>+</button></span></div>`;
    const top = bill ? `<h2>Hola, ${esc(me.name)}</h2>${billHtml(bill)}` : `
      <h2>Hola, ${esc(me.name)}. ¿Venís?</h2>
      <div class="choice" role="group" aria-label="¿Venís?">${option('yes', me.rsvp === 'yes', 'Voy')}${option('no', me.rsvp === 'no', 'No voy')}</div>
      <p class="said hint" id="said" role="status"></p>
      <div class="fold" id="f-more" data-open="${me.rsvp === 'yes'}"><div>
        <div class="row"><span class="grow">Como carne</span><span class="seg" role="group" aria-label="Como carne">${option('meat', me.come_carne, 'Sí')}${option('veg', !me.come_carne, 'No')}</span></div>
        ${plus ? '' : '<button class="btn wide bring" id="bring" data-do="plus" data-n="1">Voy con alguien</button>'}
        <div class="fold" id="f-plus" data-open="${plus > 0}"><div>
          ${step('plus', 'Vienen conmigo', plus, 'Uno menos', 'Uno más', L.MAX_PLUS)}
          ${step('pveg', 'De ellos, sin carne', veg, 'Uno menos sin carne', 'Uno más sin carne', plus)}
        </div></div>
      </div></div>`;
    const list = expenses.map((e) => {
      const inside = `<span class="grow">${esc(e.description) || 'Sin descripción'}${e.es_carne ? '<small>Carne</small>' : ''}</span><span class="num">${esc(fmt(e.price))}</span>`;
      return bill ? `<div class="row">${inside}</div>` : `<button class="row" id="g-${esc(e.id)}" data-do="gasto" data-id="${esc(e.id)}">${inside}</button>`;
    }).join('');
    return `${top}
      <h2>Lo que gastaste</h2>
      <div id="list">${list || `<p class="hint">${bill ? 'No cargaste gastos.' : 'Si compraste algo para el asado, cargalo acá y se descuenta de lo tuyo.'}</p>`}</div>
      ${bill ? '' : '<button class="btn wide" id="gasto-add" data-do="gasto">Agregar gasto</button>'}
      ${going.length ? `<h2>También ${going.length === 1 ? 'viene' : 'vienen'}</h2><p>${esc(going.join(', '))}</p>` : ''}`;
  }

  // ---- Actions ----
  // Changes go one after the other, and the page always ends up showing what the server has.
  let busy = 0, line = Promise.resolve();
  let want = null;         // the answer as tapped, not sent yet
  let real = null;         // the last answer the server confirmed
  function save(method, path, body) {
    busy++;
    const run = line.then(() => api(method, path, typeof body === 'function' ? body() : body))
      .then((d) => { data = d; real = { ...d.me }; if (want) Object.assign(data.me, want); failed = ''; })
      .finally(() => { busy--; });
    line = run.catch(() => {});
    return run;
  }
  // Shown right away; taps made while one is being saved are sent together afterwards.
  async function answer(change) {
    const { rsvp, come_carne, plus = 0, plus_veg = 0 } = data.me;
    if (!want) real = real || { ...data.me };
    const waiting = !!want;
    want = { rsvp: rsvp || 'yes', come_carne, plus, plus_veg, ...change };
    want.plus_veg = Math.min(want.plus_veg, want.plus);
    Object.assign(data.me, want);
    said = 'Guardando…'; failed = '';
    render();
    if (waiting) return;
    try {
      await save('PUT', '/me', () => { const body = want; want = null; return body; });
    } catch (e) {
      if (e.code === 'closed' || e.code === 'bad_link') { want = null; said = ''; await start(); return; }
      if (!want) { Object.assign(data.me, real); failed = explain(e); }
    }
    if (!want) said = '';
    render();
  }
  async function join() {
    const linked = location.hash.slice(1);
    const r = await api('POST', '/join', picked);
    store.set(MINE + linked, r.key);
    history.replaceState(null, '', '#' + r.key);      // the open page works without storage too
    await start();
  }

  const clicks = {
    retry: start,
    close: (d, el) => el.closest('dialog').close(),
    who: (d) => {
      picked = { id: d.id };
      $('t-me').textContent = '¿Sos ' + data.people.find((p) => p.id === d.id).name + '?';
      $('me-error').textContent = '';
      $('d-me').showModal();
    },
    join: async (d, el) => {
      el.disabled = true;
      try { await join(); $('d-me').close(); }
      catch (e) { $('me-error').textContent = explain(e); }
      finally { el.disabled = false; }
    },
    yes: () => answer({ rsvp: 'yes' }),
    no: () => answer({ rsvp: 'no' }),
    meat: () => answer({ come_carne: true }),
    veg: () => answer({ come_carne: false }),
    plus: (d) => answer({ plus: Math.max(0, Math.min(L.MAX_PLUS, (data.me.plus || 0) + Number(d.n))) }),
    pveg: (d) => answer({ plus_veg: Math.max(0, Math.min(data.me.plus || 0, (data.me.plus_veg || 0) + Number(d.n))) }),
    gasto: (d) => {
      const e = d.id && data.expenses.find((x) => x.id === d.id);
      editing = e ? e.id : L.uid();
      $('t-gasto').textContent = e ? 'Editar gasto' : 'Agregar gasto';
      $('g-desc').value = e ? e.description : '';
      $('g-price').value = e ? L.priceInput(e.price) : '';
      $('g-carne').checked = !!(e && e.es_carne);
      $('g-delete').hidden = !e;
      $('g-error').textContent = '';
      preview();
      $('d-gasto').showModal();
      $('g-desc').focus();
    },
    'gasto-delete': (d, el) => finish(el, 'DELETE'),
  };
  async function finish(button, method, body) {
    button.disabled = true;
    $('g-error').textContent = '';
    try { await save(method, '/expenses/' + encodeURIComponent(editing), body); render(); $('d-gasto').close(); }
    catch (e) {
      if (e.code === 'closed' || e.code === 'bad_link') { $('d-gasto').close(); await start(); } else $('g-error').textContent = explain(e);
    } finally { button.disabled = false; }
  }
  function preview() {
    const n = L.parsePrice($('g-price').value);
    $('g-note').textContent = n === null ? 'No entiendo ese precio. Ejemplo: 45.000 o 45.000,50' : n === '' ? '' : 'Se guarda como ' + fmt(n);
    return n;
  }
  const submits = {
    add: async (form) => {
      const name = $('new-name').value.trim(), button = form.querySelector('button');
      if (!name) { $('add-error').textContent = 'Poné tu nombre.'; $('new-name').focus(); return; }
      picked = { name };
      button.disabled = true;
      try { await join(); }
      catch (e) { $('add-error').textContent = explain(e); }
      finally { button.disabled = false; }
    },
    gasto: async (form) => {
      const price = preview();
      if (!price) { $('g-error').textContent = 'Poné cuánto salió.'; $('g-price').focus(); return; }
      await finish(form.querySelector('.primary'), 'PUT', { description: $('g-desc').value.trim(), price, es_carne: $('g-carne').checked });
    },
  };

  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-do]');
    if (el) clicks[el.dataset.do](el.dataset, el);
  });
  document.addEventListener('submit', (e) => { e.preventDefault(); submits[e.target.dataset.submit](e.target); });
  $('g-price').addEventListener('input', preview);
  window.addEventListener('hashchange', () => { view('loading'); start(); });
  // Back from WhatsApp: the host may have closed the asado. Not while something is being typed.
  document.addEventListener('visibilitychange', () => {
    const typing = document.querySelector('dialog[open]') || ($('new-name') && $('new-name').value);
    if (document.visibilityState === 'visible' && !typing && !busy) start();
  });
  start();
})();
