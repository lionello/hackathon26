// All timestamps are integer epoch milliseconds (UTC). Ids are UUID strings generated in JS.
export const schema = `
create table if not exists users (
  id text primary key,
  consentkeys_sub text not null unique,
  email text,
  postal_code text not null default 'V6B 1A1',
  created_at integer not null,
  updated_at integer not null
);

create table if not exists watch_items (
  id text primary key,
  user_id text not null references users(id) on delete cascade,
  query text not null,
  created_at integer not null
);
create index if not exists watch_items_user_id_idx on watch_items(user_id);

create table if not exists user_stores (
  id text primary key,
  user_id text not null references users(id) on delete cascade,
  source text not null,
  store_id text not null,
  created_at integer not null,
  unique(user_id, source, store_id)
);

create table if not exists source_cache (
  source text not null,
  cache_key text not null,
  payload text not null,
  expires_at integer not null,
  created_at integer not null,
  updated_at integer not null,
  primary key(source, cache_key)
);
create index if not exists source_cache_expires_at_idx on source_cache(expires_at);

create table if not exists notifications_sent (
  user_id text not null references users(id) on delete cascade,
  watch_item_id text not null references watch_items(id) on delete cascade,
  source text not null,
  source_item_id text not null,
  sent_at integer not null,
  primary key(user_id, watch_item_id, source, source_item_id)
);

create table if not exists worker_jobs (
  id text primary key,
  kind text not null,
  user_id text references users(id) on delete cascade,
  status text not null default 'pending',
  attempts integer not null default 0,
  run_after integer not null,
  last_error text,
  created_at integer not null,
  updated_at integer not null,
  finished_at integer
);
create index if not exists worker_jobs_claim_idx on worker_jobs(status, run_after, created_at);
create index if not exists worker_jobs_user_idx on worker_jobs(user_id, status, updated_at desc);
`;
