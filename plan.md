# Asado Calculator — Project Plan

> Self-contained handoff doc. This project is **independent** from the bullmedia
> (`bullmg-admin`) software. Open a Claude/dev session **in this folder**
> (`asado-calculator/`), not in the work repo.

**Status (2026-12-24):** everything planned is built and live. What the app does, and what is
still open, is in [`docs/features.md`](docs/features.md). `main` is what runs on the server;
pushing to `dev` deploys nothing.

## What this is

A tool to split the cost of an asado: enter expenses, mark who eats meat and who
paid, and it calculates what each person owes. Meat expenses are split only among
meat-eaters; everything else is split among everyone. Amounts round **up** to whole
pesos.

It started as a single file with `localStorage`. The backend made the data **portable** (not
trapped in one browser), added **multiple asados** and a **persistent people roster**, and
later public invite links for guests.

## Goals

1. Store multiple asados (events) server-side, not in localStorage.
2. Persistent people roster — reuse the same people across asados.
3. Portable: open the app from anywhere on the LAN/VPN and see the same data.
4. Single user (just the owner) on Tailscale. Guests only get invite links, on a separate
   public address.

## Architecture (decided)

| Piece | Decision |
|---|---|
| Frontend | Plain HTML/CSS/JS in `web/`, no build step. Talks to the API on the same address. |
| Backend | Tiny Node + Express API (`api/`). |
| Backend hosting | **Docker container on the existing Docker VM** (the one running Karakeep etc.) — no new LXC. |
| Database | New `asado` database on the **existing Postgres LXC** (reuse it; don't spin up a new DB). |
| Access | The app: Tailscale only. Invite pages: public through a Cloudflare Tunnel (see Invites). |
| Auth | One password per device sign-in, session cookie; bearer `API_TOKEN` for scripts. |

Reference environment: `containers` box is Debian 13 / Node 22 — the Docker image
uses `node:22-alpine`.

## Data model

- **people**: `id` (client text id), `name`, `last_name`, `come_carne`, `phone`, `is_me` (the organizer)
- **places**: `id`, `name`, `address`
- **asados**: `id`, `name`, `event_date`, `event_time`, `place_id`→places, `grams`, `closed`, `invite_key`, `version`, timestamps
- **expenses**: `id`, `asado_id`→asados, `description`, `price`, `es_carne`, `paid_by`, `position`
- **asado_participants**: `id`, `asado_id`→asados, `person_id`→people (nullable, the
  roster link), `name`, `come_carne`, `pagado`, `paid_amount`, `is_host`, `rsvp`, `position`,
  `plus` (people they bring), `plus_veg` (of them, without meat), `plus_places` (unnamed
  places those took, given back when lowered)
- **payments**: `asado_id`→asados, `from_id`, `to_id`, `amount`: what one already gave another
  (`paid_amount` is the older form, read as paid to the organizer)
- **invites**: `participant_id`, `asado_id`→asados, `key`, `claimed`, `sent`, `billed`

Primary keys are **client-supplied text ids** (frontend already generates them), so
"save the whole asado" stays simple and stable.

## API (built — see `api/README.md` for details)

- `GET /api/health` — no auth, reachability check
- People: `GET/POST /api/people`, `PUT/DELETE /api/people/:id`
- Places: `GET/POST /api/places`, `PUT/DELETE /api/places/:id`, `POST /api/places/search`
- Asados: `GET/POST /api/asados`, `GET/PUT/DELETE /api/asados/:id`
- `PUT /api/asados/:id` does a **full transactional replace** of that asado's
  expenses + participants, and refuses (409) if the caller's `version` is stale.
- Sign-in: `GET /api/session`, `POST /api/login`, `POST /api/logout`.

## Frontend

Plain files, no build step: `index.html`, `styles.css` (three themes, only colours
differ), `theme.js` (applies the theme before first paint), `logic.js` (pure rules, tested
in `api/test`), `app.js` (screen, storage, syncing).

- **Flow:** Gente → Gastos → Cobrar. Gente starts with the headcount, which creates
  "Persona 1…N"; names come later. Unnamed people count for the meat and the split.
- **Saving:** every change goes to localStorage, then to the server with the version it
  started from. If another device saved first, the server answers 409 and the client
  merges both sets of changes. Unsent changes are retried, also after a reload.
- **Payments:** balances add up to zero and `split()` in `logic.js` turns them into who pays
  whom, whoever put the most first. What was paid is stored per pair, so a later gasto shows
  the difference. The organizer (`is_me`, `is_host`) is in every open asado and fronted every
  gasto without a payer.
- **Themes:** Brasas (default), Mantel, Malbec; chosen in Ajustes, kept per device.
- **Installable:** `app.webmanifest` and `icons/`. No service worker, so it needs a connection
  to open. When the user comes back to it, it reloads if the server has newer files.
- Opened as a local file, the app works without a server in that browser.

## Live deployment

Addresses, host names and paths are deliberately not in this public repo. They are in
`server-notes.local` on the owner's computer (ignored by git).

- One Docker VM runs `api/docker-compose.yml`: a Tailscale sidecar that serves HTTPS on
  the tailnet, and the API container, which also serves `web/`.
- **Auto-deploy:** `deploy.sh` runs every minute from a systemd timer. When `origin/main`
  moves it builds `api/Dockerfile.test` (the test suite) and deploys only if that passes.
  A rewritten history is refused. An unfinished rebuild is retried.
- The container applies `schema.sql` every time it starts.

```bash
journalctl -u asado-deploy.service -n 50 --no-pager   # what the last deploys did
systemctl start asado-deploy.service                  # deploy now
```

## Invites

Design and reasons: `docs/superpowers/specs/2026-12-24-invites-design.md`.

- `api/guest.js` is a second listener (127.0.0.1:8788) with only the guest page
  (`web/guest.html`, `web/guest.js`) and its routes. The tunnel must point there, never at 8787.
- The host sends each person their link with a `wa.me` address, from their own WhatsApp.
- Guests change their answer, carne / sin carne and their own gastos, until the host closes
  the asado. Then each link shows that person's bill.
- `invites` holds the personal links; `asados.invite_key` the group's; `rsvp` is in
  `asado_participants` and `closed` in `asados`, both part of the normal save.
- The server runs `web/logic.js` itself for the bill, so guest and host see the same amount.

## Security model

- Sign in once per device with `APP_PASSWORD` (or `API_TOKEN` when it isn't set). The
  session is a signed, HttpOnly, SameSite=Strict cookie that lasts 180 days. Changing
  either secret signs every device out.
- Nothing served before signing in contains data or secrets. No CORS, cross-site writes
  are refused, and a strict Content-Security-Policy allows no inline scripts or styles.
- 10 wrong passwords per address (100 overall) pause sign-in for 15 minutes.
- `api/validate.js` checks all input. Errors sent to the browser carry no details.

**Before making the whole app public** (invites don't need it): change `API_TOKEN` (older versions showed it to anyone
who could open the page), set a long `APP_PASSWORD`, limit the database's `pg_hba.conf`
to the Docker VM, and make this repo private or accept that its history lists the old
internal addresses.

## Deploy (reference runbook)

### Step 1 — Postgres LXC: create DB + user
```bash
sudo -u postgres psql <<'SQL'
CREATE USER asado WITH PASSWORD 'PICK_A_STRONG_PASSWORD';
CREATE DATABASE asado OWNER asado;
SQL
```
Allow the Docker VM to connect (adjust subnet):
- `postgresql.conf`: `listen_addresses = '*'`
- `pg_hba.conf`: `host  asado  asado  <DOCKER_VM_SUBNET> scram-sha-256`
- `sudo systemctl restart postgresql`

### Step 2 — Docker VM: run the API
```bash
# get the code onto the VM (git clone or rsync this folder), then:
cd asado-calculator/api
cp .env.example .env
nano .env            # DATABASE_URL → PG LXC IP; API_TOKEN → openssl rand -hex 32; APP_PASSWORD; TS_AUTHKEY
docker compose up -d --build
docker compose logs -f asado-api
```

### Step 3 — Test
```bash
curl -s http://<DOCKER_VM_IP>:8787/api/health                 # {"ok":true}
curl -s -H "Authorization: Bearer <TOKEN>" http://<DOCKER_VM_IP>:8787/api/people   # []
```
