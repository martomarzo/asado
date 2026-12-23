import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import 'dotenv/config';
import { createApp } from './app.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
// A dropped idle connection must not take the process down; the next query reconnects.
pool.on('error', (err) => console.error('db connection lost:', err.message));

const app = createApp({
  pool,
  token: process.env.API_TOKEN,
  password: process.env.APP_PASSWORD,
  webDir: process.env.WEB_DIR || path.join(here, 'web'),
});

const port = process.env.PORT || 8787;
app.listen(port, () => console.log(`asado-api listening on :${port}`));
