# Features

What the app does today, and where each part lives in the code. Status on 2026-12-24: all of
it is live. The day-by-day history is in [`CHANGELOG.md`](../CHANGELOG.md); how it is built and
run, in [`plan.md`](../plan.md) and [`api/README.md`](../api/README.md).

## For the host (private app, over Tailscale)

### Gente: how many, and how much meat
- Pick a number and every place is created at once ("Persona 1", "Persona 2"…). The kilos of
  meat show right away; names can come later.
- Say how many don't eat meat without choosing who, and set the grams per person (300, 400,
  500 or any other), saved with each asado.
- Names link to people saved in "Mis personas". Anyone new you name is saved there on their
  own, with their meat preference. People who add themselves from the group link are not.
- The host is always in, counted, and can't be removed or marked as not coming.
- The list shows who is coming: ✓ Viene, Sin responder or No viene, with carne in small text.
- Tapping someone opens everything about them: name, Viene / No viene, whether they eat
  meat, who they bring, their WhatsApp number and invite, remove.
- **"Vincular con mis personas"** (in that window) ties a name to a saved person, likely matches first.
  The saved name and number come along; carne too, unless they already answered. The link is
  kept with each asado (`asado_participants.person_id`), closed ones included, so attendance
  can be counted later. Removing someone from "Mis personas" also drops their links.
- **"Viene con alguien"**: up to 10 people without a name, and how many of them don't eat
  meat. They show as "+2", count for the headcount, the kilos and the split, and whoever
  brings them pays for all. They take free "Persona N" places, and give them back if lowered.

### Gastos
- Description, price ("45.000" is forty-five thousand), whether it is meat, and who paid.
- Meat is split only among those who eat it; everything else among everyone who comes.
  Shares round up to whole pesos.
- A warning when there is meat but nobody eats it.

### Cobrar
- Who pays whom. Whoever put in more than their share is paid directly by those who owe, the
  one who put the most first, and the host pays like everybody else. The few pesos left from
  rounding go to whoever put the most.
- "Ya pagó" marks each payment and "Deshacer" undoes it; if a gasto is added later, only the
  difference is asked for. Below, what each person had to pay and what they put.
- **Cerrar asado** locks guests' changes and shows each one their bill. If some didn't answer,
  it asks who didn't come. **Mandar las cuentas** sends each amount by WhatsApp. **Reabrir** undoes it.

### Invitar por WhatsApp
- "Agregar número" saves a person's number once, with country code, in "Mis personas". Then
  "Enviar" opens their chat with the message and their personal link; the host presses send.
- A link can also be sent without saving a number: WhatsApp asks which chat.
- One link for the group, with "Copiar link" and "Compartir".
- Shows who was sent the link and what they answered. "Cambiar link" makes a new one and the
  old one stops working.

### Personas and Lugares
- Screens of their own, apart from any asado. Personas: name, carne and WhatsApp number.
- Personas has a search (name or number), colored tags, and filters for Come carne, Sin carne,
  Sin número and, when there are any, Repetidas. The same name (accents and capitals aside) or
  the same number can't be saved twice; similar people are shown while typing a new name.
- Lugares: a name and an address, suggested while typing (LocationIQ, through the server) or
  written by hand. Editing a place updates every asado that uses it.

### General
- The open asado is a card on top: date, name, time, place and what is missing, with Editar and
  Nuevo. Tapping its name (or Cambiar, on wide screens) lists all of them.
- Several asados, listed by date, soonest first; closed ones apart at the bottom with a lock. Three styles in Ajustes: Brasas (default), Mantel, Malbec.
- One password per device.
- Installable on a phone: own icon, no address bar, and it updates itself when you come back.
- Changes made without signal are kept on the device, retried, and combined with changes from
  other devices.

## For guests (public invite page, no password)

- A **personal link** already knows who they are. With the **group link** they pick their name
  or add it; that phone is remembered. A name can only be taken once.
- They answer Voy / No voy first; then whether they eat meat and, with "Voy con alguien",
  how many they bring and how many of those don't eat meat. They can also add, edit or delete **their own**
  gastos. Nothing else can be changed.
- "No voy" leaves the kilos and the split; what they spent is still credited. No answer counts
  as coming.
- A new guest takes a free "Persona N" before the headcount grows.
- They see the asado's name, date, time, place (with a map link) and who else is coming.
  Anyone with a link, the group's included, can see the address. Never phone numbers, "Mis
  personas" or other people's money.
- Once the asado is closed, the same link shows what they owe or get back, and
  who they pay or who pays them.

## Security

- The public tunnel reaches a separate listener that has only the invite pages. The private
  app cannot be opened through it.
- Links carry a random 128-bit key after `#`, so it stays out of request addresses and logs.
- Sign-in with a signed, HttpOnly cookie; limits on failed passwords, unknown links and guest
  changes; strict Content-Security-Policy; all input is checked.
- The server refuses to start with a missing, short or placeholder secret.
- Every deploy runs the tests first and is cancelled if they fail.

## Where it lives

| Feature | Files |
|---|---|
| Screens, saving and syncing | `web/index.html`, `web/app.js`, `web/styles.css` |
| Money, headcount, merging, phone and message rules | `web/logic.js` |
| Styles | `web/theme.js`, `web/styles.css` |
| Invite page | `web/guest.html`, `web/guest.js` |
| Installable app | `web/app.webmanifest`, `web/icons/` |
| Private API | `api/app.js`, `api/invites.js`, `api/places.js` |
| Public API | `api/guest.js` |
| Shared: headers, limits, database, input checks | `api/http.js`, `api/store.js`, `api/validate.js` |
| Tables | `api/schema.sql` |
| Containers and the public tunnel | `api/docker-compose.yml` |
| Tests | `api/test/` |

## Still open

- Not tried yet on real devices: sending with the real WhatsApp app, and the installed app on
  a phone. Both were only tested in a desktop browser.
- Not confirmed on the live app (it needs the password), though all work with test data: that a
  saved "+1" and a link to a saved person are still there after reopening it, that Cobrar looks
  right on real asados with the new who-pays-whom, and that the organizer isn't saved twice in
  Personas (if so, one is marked "Repetida" or has another name: delete the old one).
- Next idea: count attendance per person. The links to saved people are already stored with
  each asado; there is no screen for it yet. People who come as a "+1" can't be counted.
- If someone on the list also joins with another name from the group link, they appear twice and
  one has to be deleted by hand.
- Change `API_TOKEN`: older versions exposed it to anyone who could open the page.
- Limit database access in `pg_hba.conf` to the Docker machine.
- Make the repository private (the server will then need a deploy key).
- Idea, not started: show a message instead of stopping the app when `APP_PASSWORD` is too short.
