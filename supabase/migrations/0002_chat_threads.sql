-- Chat threads and messages for the /ask interface.
-- Enables persistent multi-thread conversation history.

create table if not exists chat_threads (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null,
  title      text not null default 'New conversation',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists chat_threads_user_updated_idx
  on chat_threads (user_id, updated_at desc);

create table if not exists chat_messages (
  id         uuid primary key default gen_random_uuid(),
  thread_id  uuid not null references chat_threads(id) on delete cascade,
  user_id    uuid not null,
  role       text not null check (role in ('user', 'assistant')),
  content    text not null,
  created_at timestamptz not null default now()
);

create index if not exists chat_messages_thread_created_idx
  on chat_messages (thread_id, created_at asc);

alter table chat_threads disable row level security;
alter table chat_messages disable row level security;
