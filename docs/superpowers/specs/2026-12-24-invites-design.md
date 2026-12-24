# Invites: public links for guests

**Why.** The host was asking everyone by hand who comes, who eats meat and who spent what.
Guests should answer that themselves; everything else stays with the host.

**Goals.** Free hosting. Send each person their link from the host's own WhatsApp in one tap.
Guests confirm (voy / no voy), choose carne / sin carne and manage only their own gastos.
The host closes the asado and everyone sees what they owe.

**Not goals.** Sending WhatsApp messages without the host's tap, guest accounts, payments,
making the owner's app public.

## Approaches
1. **Cloudflare Tunnel to the existing Docker VM (chosen).** Free, keeps the database and the
   deploys. Works only while the home server is on.
2. Render's free plan: sleeps when idle and the free database expires.
3. Rewriting for Cloudflare's own hosting: independent of the home server, but a new backend.

## Design
- A second listener (`api/guest.js`, 127.0.0.1:8788) has only the guest page and its few
  routes. The tunnel points there, so the owner's app cannot be reached through it.
- Links look like `PUBLIC_URL/#<128-bit key>`. After `#`, so the key is never in a request
  address or in a log. A **personal** key is one participant; the **group** key lets someone
  pick a free name or add theirs, and hands back that participant's personal key.
- Once a name answered or was picked, the group link can't take it. The host can change any
  link, which cuts off the old one.
- Guest writes lock the asado, bump its `version` and are refused once it is `closed`. The
  host's existing 409 + merge handles both editing at once.
- "No voy" leaves the kilos and the split; what they spent is still credited. No answer counts
  as coming; when closing, the host unticks who didn't come.
- A new guest takes the first free "Persona N" before the headcount grows.
- Guests see the name, date, names of who is coming and their own gastos. Never phone numbers,
  "Mis personas" or other people's money.
- Phone numbers belong to "Mis personas". Without one, WhatsApp asks which chat to use.
