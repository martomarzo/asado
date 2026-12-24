import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import 'dotenv/config';
import { createApp } from './app.js';
import { createGuestApp } from './guest.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
// A dropped idle connection must not take the process down; the next query reconnects.
pool.on('error', (err) => console.error('db connection lost:', err.message));

const webDir = process.env.WEB_DIR || path.join(here, 'web');
const app = createApp({
  pool,
  token: process.env.API_TOKEN,
  password: process.env.APP_PASSWORD,
  publicUrl: process.env.PUBLIC_URL,
  locationKey: process.env.LOCATIONIQ_KEY,
  webDir,
});

const port = process.env.PORT || 8787;
app.listen(port, () => console.log(`asado-api listening on :${port}`));

// The only part the public tunnel points at.
const guestPort = process.env.GUEST_PORT || 8788;
createGuestApp({ pool, webDir }).listen(guestPort, '127.0.0.1', () => console.log(`guest pages listening on 127.0.0.1:${guestPort}`));
