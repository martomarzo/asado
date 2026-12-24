# People, places, start time and paying each other directly

Approved 2026-12-24.

**Why:** guests need to know when and where to go; people should be managed apart from any
asado; the host is always the same person; and whoever paid the most should be paid directly.

**What**
- `people.is_me` marks the organizer. They are in every open asado, can't be removed or marked
  "No viene". Closed asados are left alone.
- Personas and Lugares are screens of their own. Places are `name` + `address`; the address
  autocompletes through the server (`LOCATIONIQ_KEY`), or is typed by hand.
- `asados.event_time` and `asados.place_id`, both optional, shown in the invite message and page.
- Gente is plain text; a tap opens the person, where the name is edited.
- Money: everybody's balance is `share - put - settled`. Those who owe pay those who are owed,
  whoever put the most first. Payments are stored per pair (`payments`), and the older
  "settled with the host" amounts are read as payments to the host. Rounding left over goes to
  whoever put the most, so the balances add up to zero.

**Approaches considered**
- A separate people database or app: duplicates login and data, breaks links to asados.
- LocationIQ from the browser: exposes the key.
- Everything through the host (as before): the host owes what others should pay directly.
