// Saved places, and the address search. The search goes through here so the LocationIQ key
// never reaches the browser.
import { Refused, wrap } from './http.js';
import { parseId, parsePlace, parseSearch } from './validate.js';

const SEARCH = 'https://api.locationiq.com/v1/autocomplete';
const MAX_CACHED = 300;

// One readable line. LocationIQ often knows the street but not the number, so the number that
// was typed is put back.
export function addressLine(r, typed) {
  const a = r.address || {};
  const isStreet = !a.road && r.class === 'highway';
  const road = a.road || (isStreet ? a.name : '');
  const number = a.house_number || (road && (typed.match(/\s(\d{1,5})(?=\s*(,|$))/) || [])[1]) || '';
  const street = road ? (road + ' ' + number).trim() : '';
  const name = a.name && a.name !== road && a.name !== a.house_number ? a.name : '';
  const parts = [name, street, a.city || a.town || a.village || a.suburb, a.state, a.country].filter(Boolean);
  const line = parts.filter((p, i) => parts.indexOf(p) === i).join(', ');
  return (line || r.display_name || '').slice(0, 300);
}

export function addPlaceRoutes(app, { pool, key, fetch = globalThis.fetch }) {
  app.get('/api/places', wrap(async (req, res) => {
    res.json((await pool.query('select id, name, address from places order by lower(name)')).rows);
  }));
  app.post('/api/places', wrap(async (req, res) => {
    const id = parseId(req.body && req.body.id, 'id'), p = parsePlace(req.body);
    await pool.query('insert into places (id, name, address) values ($1, $2, $3)', [id, p.name, p.address]);
    res.json({ ok: true, id });
  }));

  const cache = new Map();
  app.post('/api/places/search', wrap(async (req, res) => {
    const q = parseSearch(req.body);
    if (!key) return res.json({ off: true, results: [] });
    if (q.length < 3) return res.json({ results: [] });
    const known = cache.get(q.toLowerCase());
    if (known) return res.json({ results: known });
    let found;
    try {
      const r = await fetch(SEARCH + '?' + new URLSearchParams({ key, q, limit: '5', dedupe: '1', 'accept-language': 'es' }),
        { signal: AbortSignal.timeout(6000) });
      if (r.status === 404) found = [];          // nothing by that name
      else if (!r.ok) throw new Error('HTTP ' + r.status);
      else found = await r.json();
      if (!Array.isArray(found)) throw new Error('unexpected answer');
    } catch (err) {
      console.error('address search failed:', err.message);     // the message never has the key
      throw new Refused(502, 'search_failed');
    }
    const results = [...new Set(found.map((r) => addressLine(r, q)).filter(Boolean))];
    if (cache.size >= MAX_CACHED) cache.clear();
    cache.set(q.toLowerCase(), results);
    res.json({ results });
  }));

  app.put('/api/places/:id', wrap(async (req, res) => {
    const p = parsePlace(req.body);
    const { rows } = await pool.query('update places set name = $2, address = $3 where id = $1 returning id', [parseId(req.params.id, 'id'), p.name, p.address]);
    if (!rows.length) throw new Refused(404, 'not_found');
    res.json({ ok: true });
  }));
  app.delete('/api/places/:id', wrap(async (req, res) => {
    await pool.query('delete from places where id = $1', [parseId(req.params.id, 'id')]);
    res.json({ ok: true });
  }));
}
