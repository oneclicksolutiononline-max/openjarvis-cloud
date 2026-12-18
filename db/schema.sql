-- JARVIS v2 schema. Plain Postgres: runs on Supabase, Neon or any Postgres 14+.
-- Applied automatically (idempotent) on first use by lib/store.js.

create table if not exists devices (
  id text primary key,
  name text not null,
  role text not null check (role in ('owner','agent')),
  token_hash text not null unique,
  created_at timestamptz not null default now(),
  last_seen timestamptz,
  revoked boolean not null default false
);

create table if not exists pair_codes (
  code_hash text primary key,
  role text not null check (role in ('owner','agent')),
  expires_at timestamptz not null,
  attempts int not null default 0
);

create table if not exists conversations (
  id text primary key,
  title text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists messages (
  conversation_id text not null references conversations(id) on delete cascade,
  seq int not null,
  role text not null check (role in ('user','assistant')),
  content jsonb not null,
  created_at timestamptz not null default now(),
  primary key (conversation_id, seq)
);

create table if not exists memories (
  id text primary key,
  kind text not null default 'fact',
  body text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists activity (
  id bigserial primary key,
  ts timestamptz not null default now(),
  kind text not null,
  risk text not null default 'none',
  status text not null default 'done',
  summary text not null,
  detail jsonb,
  device_id text
);
create index if not exists activity_ts on activity (ts desc);

create table if not exists commands (
  id text primary key,
  device_id text not null,
  action text not null,
  args jsonb not null default '{}'::jsonb,
  status text not null default 'queued' check (status in ('queued','sent','done','failed','cancelled','expired')),
  result jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index if not exists commands_queue on commands (device_id, status, created_at);

create table if not exists usage_daily (
  day date not null,
  model text not null,
  input_tokens bigint not null default 0,
  output_tokens bigint not null default 0,
  cache_read_tokens bigint not null default 0,
  cache_write_tokens bigint not null default 0,
  searches bigint not null default 0,
  tts_chars bigint not null default 0,
  usd numeric(12,6) not null default 0,
  primary key (day, model)
);

create table if not exists kv (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);

create table if not exists reminders (
  id text primary key,
  due_at timestamptz not null,
  body text not null,
  status text not null default 'pending' check (status in ('pending','delivered','cancelled')),
  created_at timestamptz not null default now()
);
create index if not exists reminders_due on reminders (status, due_at);
