-- 003_multitenant.sql
-- Move from the v0.1 single-tenant tables to users / agents / login requests.
--
-- The old rows are copied into a stable "local" user so existing installs keep
-- their login state. The new application never reads the old tables directly.
-- All upstream cookie material stays AES-256-GCM sealed; row-level security is
-- intentionally deferred (see docs/database-permissions.md).

create table if not exists nova.users (
  id uuid primary key default gen_random_uuid(),
  kind text not null default 'nju',
  slug text,
  display_name text,
  status text not null default 'active',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  last_seen_at timestamptz,
  constraint users_kind_check check (kind in ('nju', 'local', 'legacy')),
  constraint users_status_check check (status in ('active', 'disabled')),
  constraint users_slug_not_blank check (slug is null or btrim(slug) <> '')
);

create unique index if not exists users_slug_key
  on nova.users (slug)
  where slug is not null;

comment on column nova.users.slug is
  'Stable system-user key (local/legacy). NULL for normal NJU users.';

-- Stable owner for pre-v0.2 data and for trusted stdio bootstrap.
insert into nova.users (id, kind, slug, display_name)
values ('00000000-0000-4000-8000-000000000001', 'local', 'local', '本地/迁移账号')
on conflict (id) do nothing;

create table if not exists nova.nju_accounts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references nova.users(id) on delete cascade,
  username text not null,
  display_name text,
  identity jsonb not null default '{}'::jsonb,
  identity_fetched_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint nju_accounts_username_not_blank check (btrim(username) <> '')
);

-- A CAS principal belongs to exactly one Nova user. This prevents two users
-- from silently sharing (and revoking) the same upstream session.
create unique index if not exists nju_accounts_username_lower_key
  on nova.nju_accounts (lower(username));

create index if not exists nju_accounts_user_updated_idx
  on nova.nju_accounts (user_id, updated_at desc);

create table if not exists nova.agents (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references nova.users(id) on delete cascade,
  name text not null,
  kind text not null default 'pat',
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  constraint agents_name_not_blank check (btrim(name) <> ''),
  constraint agents_kind_check check (kind in ('pat', 'local', 'legacy')),
  constraint agents_name_length check (char_length(name) <= 80)
);

create index if not exists agents_user_idx
  on nova.agents (user_id, created_at desc);

create table if not exists nova.agent_tokens (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references nova.agents(id) on delete cascade,
  token_hash bytea not null unique,
  token_prefix text not null,
  scopes text[] not null default '{}'::text[],
  expires_at timestamptz,
  last_used_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists agent_tokens_agent_idx
  on nova.agent_tokens (agent_id, created_at desc);

comment on table nova.agent_tokens is
  'Only a keyed hash of the PAT is stored. The raw token is shown once by the portal.';

create table if not exists nova.portal_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references nova.users(id) on delete cascade,
  token_hash bytea not null unique,
  auth_time timestamptz not null default now(),
  expires_at timestamptz not null,
  ip_hash text,
  user_agent text,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists portal_sessions_user_idx
  on nova.portal_sessions (user_id, created_at desc);

create table if not exists nova.auth_requests (
  id uuid primary key default gen_random_uuid(),
  secret_hash bytea not null unique,
  purpose text not null,
  user_id uuid references nova.users(id) on delete cascade,
  agent_id uuid references nova.agents(id) on delete cascade,
  status text not null default 'pending',
  return_to text,
  error_code text,
  expires_at timestamptz not null,
  consumed_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  constraint auth_requests_purpose_check check (purpose in ('agent_login', 'self_signup')),
  constraint auth_requests_status_check check (status in ('pending', 'completed', 'failed', 'expired')),
  constraint auth_requests_bound_check check (
    (purpose = 'agent_login' and user_id is not null and agent_id is not null)
    or (purpose = 'self_signup')
  )
);

create index if not exists auth_requests_expiry_idx
  on nova.auth_requests (expires_at)
  where status = 'pending';

create table if not exists nova.nju_sessions (
  id uuid primary key,
  user_id uuid not null references nova.users(id) on delete cascade,
  account_id uuid not null references nova.nju_accounts(id) on delete cascade,
  castgc_sealed text not null,
  castgc_fingerprint text not null,
  source text not null,
  status text not null,
  cookie_expires_at timestamptz,
  issued_at timestamptz not null default now(),
  last_verified_at timestamptz,
  last_used_at timestamptz,
  last_error_code text,
  last_error_message text,
  next_check_at timestamptz,
  failure_count integer not null default 0,
  backoff_until timestamptz,
  lease_owner text,
  lease_until timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint nju_sessions_source_check check (source in ('password', 'castgc')),
  constraint nju_sessions_status_check check (
    status in ('active', 'expired', 'invalid', 'logged_out', 'superseded')
  ),
  constraint nju_sessions_fingerprint_not_blank check (btrim(castgc_fingerprint) <> ''),
  constraint nju_sessions_failure_count_non_negative check (failure_count >= 0)
);

comment on column nova.nju_sessions.castgc_sealed is
  'AES-256-GCM envelope, AAD = nova:castgc:<session id>. Never log or display.';

create unique index if not exists nju_sessions_one_live_per_account
  on nova.nju_sessions (account_id)
  where status in ('active', 'expired');

create index if not exists nju_sessions_user_idx
  on nova.nju_sessions (user_id, account_id, created_at desc);

create index if not exists nju_sessions_due_idx
  on nova.nju_sessions (next_check_at)
  where status = 'active';

create table if not exists nova.nju_credentials (
  account_id uuid primary key references nova.nju_accounts(id) on delete cascade,
  password_sealed text not null,
  auto_relogin boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table nova.nju_credentials is
  'Opt-in encrypted NJU password, AAD = nova:password:<account id>. Off by default.';

create table if not exists nova.events (
  id bigint generated always as identity primary key,
  user_id uuid references nova.users(id) on delete set null,
  agent_id uuid references nova.agents(id) on delete set null,
  account_id uuid references nova.nju_accounts(id) on delete set null,
  session_id uuid references nova.nju_sessions(id) on delete set null,
  event_type text not null,
  outcome text not null default 'ok',
  ip_hash text,
  user_agent text,
  detail jsonb not null default '{}'::jsonb,
  occurred_at timestamptz not null default now()
);

-- nova.events already exists in v0.1 without tenant columns. CREATE TABLE IF
-- NOT EXISTS silently keeps the old shape, so upgrade it explicitly before
-- creating indexes that reference the new columns.
alter table nova.events add column if not exists user_id uuid
  references nova.users(id) on delete set null;
alter table nova.events add column if not exists agent_id uuid
  references nova.agents(id) on delete set null;
alter table nova.events add column if not exists outcome text not null default 'ok';

-- The legacy foreign keys point at the v0.1 account/session tables. Drop them
-- now; the new constraints are added after the legacy rows have been copied.
alter table nova.events drop constraint if exists events_account_id_fkey;
alter table nova.events drop constraint if exists events_session_id_fkey;

create index if not exists events_user_occurred_idx
  on nova.events (user_id, occurred_at desc);

create index if not exists events_account_occurred_idx
  on nova.events (account_id, occurred_at desc);

create index if not exists events_type_occurred_idx
  on nova.events (event_type, occurred_at desc);

-- ---------------------------------------------------------------- legacy copy
-- Preserve old account/session/credential ids. Session and password envelopes
-- keep working because their AAD only contains the old row id.

insert into nova.nju_accounts (
  id, user_id, username, display_name, identity, identity_fetched_at, created_at, updated_at
)
select a.id,
       '00000000-0000-4000-8000-000000000001'::uuid,
       a.username,
       a.display_name,
       a.identity,
       a.identity_fetched_at,
       a.created_at,
       a.updated_at
  from nova.accounts a
 where exists (select 1 from nova.users u where u.id = '00000000-0000-4000-8000-000000000001')
on conflict (id) do nothing;

insert into nova.nju_sessions (
  id, user_id, account_id, castgc_sealed, castgc_fingerprint, source, status,
  cookie_expires_at, issued_at, last_verified_at, last_used_at,
  last_error_code, last_error_message, next_check_at, failure_count,
  backoff_until, lease_owner, lease_until, created_at, updated_at
)
select s.id,
       '00000000-0000-4000-8000-000000000001'::uuid,
       s.account_id,
       s.castgc_sealed,
       s.castgc_fingerprint,
       s.source,
       s.status,
       s.cookie_expires_at,
       s.issued_at,
       s.last_verified_at,
       s.last_used_at,
       s.last_error_code,
       s.last_error_message,
       s.next_check_at,
       s.failure_count,
       s.backoff_until,
       s.lease_owner,
       s.lease_until,
       s.created_at,
       s.updated_at
  from nova.sessions s
 where exists (select 1 from nova.nju_accounts a where a.id = s.account_id)
on conflict (id) do nothing;

insert into nova.nju_credentials (account_id, password_sealed, auto_relogin, created_at, updated_at)
select c.account_id, c.password_sealed, c.auto_relogin, c.created_at, c.updated_at
  from nova.credentials c
 where exists (select 1 from nova.nju_accounts a where a.id = c.account_id)
on conflict (account_id) do nothing;

-- Existing audit rows predate tenants, so attach them to the local user in
-- place. Re-inserting them would duplicate history and cannot be deduplicated
-- reliably because the source and destination are the same table.
update nova.events
   set user_id = '00000000-0000-4000-8000-000000000001'::uuid
 where user_id is null;

-- Now that account and session ids have been copied, point the audit foreign
-- keys at the new tables. Doing this before the copy fails on any legacy event.
alter table nova.events
  add constraint events_account_id_fkey
  foreign key (account_id) references nova.nju_accounts(id) on delete set null;
alter table nova.events
  add constraint events_session_id_fkey
  foreign key (session_id) references nova.nju_sessions(id) on delete set null;

-- Keep an explicit inventory marker so operators can see the migration source.
comment on table nova.users is
  'Nova users. Pre-v0.2 single-tenant rows were migrated to slug=local.';

-- RLS is deferred. When it is enabled, policies should key on
-- current_setting('nova.user_id', true)::uuid and agents should be scoped too.
