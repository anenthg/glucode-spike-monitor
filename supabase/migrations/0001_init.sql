-- Glucose Monitor initial schema
-- Single-user personal project. Auth is handled at the edge via Vercel password
-- protection; user_id is a hardcoded UUID supplied via NEXT_PUBLIC_USER_ID.
-- RLS is intentionally disabled (not half-on) since there is no auth.uid().

-- ---------------------------------------------------------------------------
-- meals: every food/drink/event the user logs from the phone.
-- ---------------------------------------------------------------------------
create table if not exists meals (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null,
  eaten_at    timestamptz not null,           -- always UTC; display layer converts
  name        text not null,                  -- raw text as typed
  notes       text,
  portion     text,
  kind        text not null default 'meal',   -- meal | exercise | note
  created_at  timestamptz not null default now()
);

create index if not exists meals_user_eaten_at_idx
  on meals (user_id, eaten_at desc);

-- ---------------------------------------------------------------------------
-- glucose_readings: raw CGM samples ingested from on-demand CSV exports.
-- Unique on (user_id, taken_at) so re-uploading overlapping CSVs is idempotent.
-- ---------------------------------------------------------------------------
create table if not exists glucose_readings (
  id          bigserial primary key,
  user_id     uuid not null,
  taken_at    timestamptz not null,           -- always UTC; parser normalizes from CGM TZ
  mg_dl       integer not null,
  source      text,                           -- e.g. 'cgm-export-2026-05-30.csv'
  created_at  timestamptz not null default now(),
  unique (user_id, taken_at)
);

create index if not exists glucose_readings_user_taken_at_idx
  on glucose_readings (user_id, taken_at);

-- ---------------------------------------------------------------------------
-- RLS: explicitly disabled. Edge auth handles access control.
-- Setting USING (true) would be misleading; disable wholesale.
-- ---------------------------------------------------------------------------
alter table meals disable row level security;
alter table glucose_readings disable row level security;
