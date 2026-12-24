-- Asado calculator schema (Postgres)
-- Primary keys are client-supplied text ids (the frontend already generates ids),
-- which keeps the "save the whole asado" flow simple and stable.

create table if not exists people (
  id          text primary key,
  name        text not null,
  last_name   text not null default '',
  come_carne  boolean not null default true,
  created_at  timestamptz not null default now()
);

-- Add last_name to pre-existing roster tables (idempotent).
alter table people add column if not exists last_name text not null default '';

create table if not exists asados (
  id          text primary key,
  name        text not null,
  event_date  date,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create table if not exists expenses (
  id          text primary key,
  asado_id    text not null references asados(id) on delete cascade,
  description text not null default '',
  price       numeric(12,2) not null default 0,
  es_carne    boolean not null default false,
  paid_by     text,            -- participant id who fronted this expense (credited to them); null = host
  position    integer not null default 0
);

-- Add paid_by to pre-existing expense tables (idempotent).
alter table expenses add column if not exists paid_by text;

create table if not exists asado_participants (
  id          text primary key,
  asado_id    text not null references asados(id) on delete cascade,
  person_id   text references people(id) on delete set null,  -- link to roster (recall across events)
  name        text not null default '',
  come_carne  boolean not null default true,
  pagado      boolean not null default false,
  position    integer not null default 0
);

-- 2026-12: per-asado grams of meat per person, save versions (so two devices can't
-- overwrite each other), amounts actually settled, and who the host is.
alter table asados add column if not exists grams integer not null default 400;
alter table asados add column if not exists version integer not null default 0;
alter table asado_participants add column if not exists paid_amount numeric(12,2);  -- null = only `pagado` is known (older rows)
alter table asado_participants add column if not exists is_host boolean not null default false;

-- 2026-12: invites. `rsvp` is 'yes', 'no' or null (no answer yet, counts as coming).
alter table people add column if not exists phone text not null default '';   -- digits with country code
alter table asados add column if not exists closed boolean not null default false;   -- guests can't change anything
alter table asados add column if not exists invite_key text;                  -- the link for the group
alter table asado_participants add column if not exists rsvp text;

-- 2026-12: people someone brings along. They count and pay through that person.
alter table asado_participants add column if not exists plus integer not null default 0;
alter table asado_participants add column if not exists plus_veg integer not null default 0;     -- of them, how many don't eat meat
alter table asado_participants add column if not exists plus_places integer not null default 0;  -- unnamed places they took, given back when lowered

-- Personal links. Not a foreign key to the participant: saving an asado rewrites its
-- participants, and the links must survive that (app.js removes the leftover ones).
create table if not exists invites (
  participant_id text primary key,
  asado_id       text not null references asados(id) on delete cascade,
  key            text not null unique,
  claimed        boolean not null default false,   -- answered or picked: the group link can't take it
  sent           boolean not null default false,   -- the host opened WhatsApp with the invite
  billed         boolean not null default false    -- ... and with the bill
);
create unique index if not exists idx_asados_invite_key on asados(invite_key);
create index if not exists idx_invites_asado on invites(asado_id);

create index if not exists idx_expenses_asado on expenses(asado_id);
create index if not exists idx_participants_asado on asado_participants(asado_id);

-- 2026-12: places, start time, and who pays whom.
create table if not exists places (
  id          text primary key,
  name        text not null,
  address     text not null default '',
  created_at  timestamptz not null default now()
);
alter table asados add column if not exists event_time time;
alter table asados add column if not exists place_id text references places(id) on delete set null;

-- Money one participant already gave another; '' is the organizer of an old asado that didn't
-- say who that was. Not foreign keys, for the same reason as invites. Older asados have what
-- was settled with the host in asado_participants.paid_amount; logic.js reads both.
create table if not exists payments (
  asado_id  text not null references asados(id) on delete cascade,
  from_id   text not null,
  to_id     text not null,
  amount    numeric(12,2) not null,
  primary key (asado_id, from_id, to_id)
);

-- The one person who organizes every asado.
alter table people add column if not exists is_me boolean not null default false;
create unique index if not exists idx_people_me on people(is_me) where is_me;
do $$
declare mine text;
begin
  if exists (select 1 from people where is_me) then return; end if;
  -- Already saved with the full name, or as just "Martin" and marked as the host somewhere.
  select id into mine from (
    select p.id, p.created_at, translate(lower(trim(p.name || ' ' || p.last_name)), 'áéíóú', 'aeiou') as who from people p) p
  where who = 'martin marzorati'
     or (who = 'martin' and exists (select 1 from asado_participants a where a.person_id = p.id and a.is_host))
  order by who = 'martin marzorati' desc, created_at limit 1;
  if mine is null then
    insert into people (id, name, last_name, is_me) values ('organizador', 'Martin', 'Marzorati', true);
  else
    update people set is_me = true, last_name = case when last_name = '' and name !~ '\s' then 'Marzorati' else last_name end where id = mine;
  end if;
end $$;
