# Changelog

What changed for people using the Asado calculator, newest first.

## 2026-12-24

- **New top of the screen.** The open asado is now a card with its date, name, time and place,
  and it tells you what is still missing. Tap the name to see all your asados and switch, or
  start a new one. On a computer, everything is in one row, with Editar, Cambiar and Nuevo.
- **Personas is easier to scan.** Colored tags show who eats meat and who doesn't, and a dashed
  one shows who has no number. Filter by any of them, and search by name or number.
- **No more duplicates.** A name you already have is recognised even without accents or capitals,
  and a number can belong to one person only. While you type a new name, the app shows similar
  people. Anyone already saved twice is marked "Repetida".
- **Whoever paid the most gets paid directly.** If Juan put in more than you, everybody pays
  Juan, you included, instead of everything going through you. Cobrar now lists who pays whom,
  with an "Ya pagó" button for each payment. The WhatsApp bill and the invite page name who to pay.
- **Personas and Lugares have their own screens**, at the top of the app: add, edit and delete
  people and places without opening an asado.
- **Start time and place.** Each asado can have both; they go in the WhatsApp invitation and on
  the invite page, which has a map link. Addresses are suggested as you type once the search is connected.
- **You are always the organizer**: you're in every open asado and count from the start. "Soy yo"
  is gone.
- **Names are no longer edited in the list.** Tap someone to open their window, where the name
  is. Lists have more room and even spacing.
- **Link anyone to a person you already saved.** In ⋯ next to a name, "Vincular con mis
  personas" says who they are, for example when "Juancho" joined from the group link. They get
  the saved name and number; if they already answered, what they said about carne stays.
  It also works on closed asados. Removing someone from "Mis personas" removes these links too.
- **Someone can bring people you don't know.** In ⋯ next to a name, "Viene con alguien" sets
  how many (up to 10) and how many of them don't eat meat. They show as "+2", count for the
  headcount, the kilos and the split, and whoever brings them gets one bill for everybody.
- **Guests can say it themselves**: after "Voy", their link has a "Voy con alguien" button.
  "Voy" and "No voy" are now the main thing on that page.
- **Everything about a person is in one window** (⋯): whether they come, who they bring, their
  WhatsApp number, sending the invite and copying their link. The list now shows who is
  coming; changing carne / sin carne moved to that window.
- In "Invitar por WhatsApp", the group link is now at the top.
- **Invite people by WhatsApp.** "Invitar por WhatsApp" in Gente opens the chat with each
  person and the message already written; you just press send. "Agregar número" saves each
  number once, in "Mis personas". There is also one link for the whole group,
  with a "Copiar link" button.
- **Guests answer for themselves**, without a password: whether they come, whether they eat
  meat, and what they spent. From the group link they pick their name or add it. They can't
  change anything else, and you see their answers appear in the app.
- Whoever says "No voy" leaves the kilos and the split. If they bought something, it still
  counts in their favour.
- **Cerrar asado**, in Cobrar: guests can no longer change anything and each one sees how much
  they owe or get back. You can send everyone their amount by WhatsApp, and reopen it.
- **Install it on your phone**: from the browser's menu, "Add to Home screen". It opens from
  its own icon, without the address bar, and picks up new versions on its own.
- **The list of asados is sorted by date**, soonest first. Closed ones are apart at the
  bottom, under "Cerrados", with a 🔒, which also shows at the top while one is open.
- You can change a link at any time; the old one stops working.
- Invite links open from anywhere, without Tailscale. Your own app is still private.

## 2026-12-23

- New people you name are saved to "Mis personas" automatically, with whether they eat
  meat, so next time you just pick them.

- **Start with how many you are.** Tap a number and everyone is created at once, with the
  kilos of meat to buy right there. Fill in the names whenever you want; until then they
  are "Persona 1", "Persona 2"… and already count for the split.
- Say how many don't eat meat without choosing who, and change the grams per person next
  to the kilos. Grams are now saved with each asado, so every device shows the same.
- **New look, with three styles** in Ajustes: Brasas (the default), Mantel and Malbec.
- **You now sign in with a password**, once per device. There is a "Cerrar sesión" button.
- Your changes are no longer lost without signal, when closing the page quickly, or when
  two phones edit the same asado: they are kept, retried and combined.
- Fixed: an asado that failed to load could be overwritten with another one's contents.
- Prices understand "45.000" and show what will be saved as you type.
- If a gasto is added after someone paid, Cobrar asks for the difference instead of
  showing them as paid. It also warns when there is meat but nobody eats it.
- Mark yourself with "Soy yo" and you stop appearing as owing yourself.
- Fixed: "sin carne" now sticks for saved people, a first name no longer links to someone
  else, deleting a saved person no longer blocks saving, and importing keeps who paid.
- The app no longer shows invented gastos when the server can't be reached.

## 2026-10-05

- The app now follows the order of a real asado: **1 · Gente → 2 · Gastos → 3 · Cobrar**.
  The steps are numbered, show a live status ("4 personas", "$68.000", "falta $20.750"),
  and sit in a bottom bar on phones so they're always within thumb reach.
- Creating a new asado takes you straight to adding people, with the roster list open.
- Each step shows its own summary: how many people and how many kilos of meat to buy;
  the total spent and what each person's share is; and what's left to collect.
- "Siguiente →" buttons under Gente and Gastos take you to the next step.
- Cobrar now tells apart people who owe you ("Cobrar") from people who put in more
  than their share and need money back ("Devolver"). The summary no longer shows a
  negative "Falta" or "¡todo cobrado!" while someone still owes.
- On phones, tap anywhere on a gasto or person to edit it. When adding gastos,
  "+ Otro" saves and opens a blank form for the next one, and Enter moves you along.
- The toolbar fits on phones again (it used to run off the edge), and asado dates
  show as "4/10".
- The asado date is picked from a calendar in dd/mm/aaaa format, with weeks starting
  on Monday, on every device (it used to follow the browser's US mm/dd/yyyy).
- Fixed: renaming an asado no longer erases its date.
- Deleting an asado moved into its ✎ edit dialog, and "Borrar todo" became
  "Vaciar este asado" in ⚙️ Ajustes, so they're harder to hit by accident.
- "¿Borrar…?" confirmations now appear as dialogs inside the app, matching its look,
  instead of the browser's plain pop-up.
- ⚙️ Ajustes leads with everyday settings (grams of meat per person, roster). The
  server connection settings are folded away since the shared link connects on its own.

## 2026-06-18

- First release: split an asado's costs, with meat split only among meat-eaters and
  amounts rounded up to whole pesos.
- Data saved on the home server, so it's the same on any device on the LAN/VPN.
  Several asados can be kept, and a roster of people is reused between them.
- The shared app link connects automatically, with no setup.
- Roster people have a last name. You can save someone to the roster from the list,
  add people from the roster, and search it.
- See how many kilos of meat to buy, and assign a gasto to whoever paid it so it's
  taken off what they owe.
- Phone-friendly layout with cards and big buttons. Cobrar shows only each person's total.
