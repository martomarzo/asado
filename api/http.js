// What the owner's app and the public guest app have in common.
import crypto from 'node:crypto';
import express from 'express';
import { invalid } from './validate.js';

const CSP = [
  "default-src 'none'", "script-src 'self'", "style-src 'self'", "font-src 'self'",
  "img-src 'self' data:", "connect-src 'self'", "manifest-src 'self'", "base-uri 'none'", "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

export const sha = (s) => crypto.createHash('sha256').update(String(s)).digest();
// Hash first so both sides have equal length, then compare in constant time.
export const same = (a, b) => crypto.timingSafeEqual(sha(a), sha(b));

// A request that is understood but not allowed right now; `code` goes to the browser.
export class Refused extends Error {
  constructor(status, code) { super(code); this.status = status; this.code = code; }
}

export function baseApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 'loopback');   // `tailscale serve` and cloudflared proxy from 127.0.0.1
  app.set('query parser', false);

  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy': CSP,
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    });
    if (req.secure) res.set('Strict-Transport-Security', 'max-age=31536000');
    if (req.path.startsWith('/api')) res.set('Cache-Control', 'no-store');
    next();
  });

  app.get('/api/health', (req, res) => res.json({ ok: true }));

  // The page and its API share one address, so nothing legitimate is cross-site.
  app.use('/api', (req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD') return next();
    const site = req.get('sec-fetch-site');
    const origin = req.get('origin');
    let ok = true;
    if (site) ok = site === 'same-origin' || site === 'none';
    else if (origin) {
      try { ok = new URL(origin).host === req.get('host'); } catch { ok = false; }
    }
    return ok ? next() : res.status(403).json({ error: 'cross_site' });
  });
  return app;
}

// Rejections go to the error handler below instead of crashing the process.
export const wrap = (fn) => (req, res, next) => Promise.resolve().then(() => fn(req, res)).catch(next);

// Details stay in the log; clients get a plain code.
export function errors(app) {
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    if (err instanceof invalid) return res.status(400).json({ error: 'invalid', field: err.field });
    if (err instanceof Refused) return res.status(err.status).json({ error: err.code });
    if (err.code === '23505') return res.status(409).json({ error: 'duplicate' });
    if (err.status >= 400 && err.status < 500) return res.status(err.status).json({ error: 'bad_request' });
    console.error(err);
    res.status(500).json({ error: 'server_error' });
  });
}

// Counts events per key in windows of 15 minutes.
export function limiter(now, windowMs = 15 * 60 * 1000) {
  const seen = new Map();
  return {
    over(key, max) {
      const f = seen.get(key);
      if (f && f.until <= now()) { seen.delete(key); return false; }
      return !!f && f.count >= max;
    },
    add(key) {
      const f = seen.get(key);
      if (f && f.until > now()) { f.count++; return; }
      if (seen.size > 5000) seen.clear();
      seen.set(key, { count: 1, until: now() + windowMs });
    },
    reset(key) { seen.delete(key); },
  };
}
