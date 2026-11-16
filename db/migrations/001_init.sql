-- 001_init.sql
-- Core state for NJU unified authentication. Secrets are AES-256-GCM envelopes;
-- nothing in this schema is directly usable without NOVA_MASTER_KEY.

create schema if not exists nova;

comment on schema nova is
  'NJU unified-auth state owned by the application role. Public access must remain revoked.';

create table if not exists nova.accounts (
  id uuid primary key default gen_random_uuid(),
  username text not null,
  display_name text,
  identity jsonb not null default '{}'::jsonb,
  identity_fetched_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint accounts_username_not_blank check (btrim(username) <> '')
);

create unique index if not exists accounts_username_lower_key
  on nova.accounts (lower(username));

create table if not exists nova.sessions (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references nova.accounts(id) on delete cascade,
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
  constraint sessions_source_check check (source in ('password', 'castgc')),
  constraint sessions_status_check check (
    status in ('active', 'expired', 'invalid', 'logged_out', 'superseded')
  ),
  constraint sessions_fingerprint_not_blank check (btrim(castgc_fingerprint) <> ''),
  constraint sessions_failure_count_non_negative check (failure_count >= 0)
);

comment on column nova.sessions.castgc_sealed is
  'AES-256-GCM envelope, AAD = nova:castgc:<session id>. Never log or select this column for display.';
comment on column nova.sessions.status is
  'active=believed valid; expired=recovery pending; invalid=needs manual action; logged_out; superseded.';

-- At most one live session per account. Session history is retained.
create unique index if not exists sessions_one_active_per_account
  on nova.sessions (account_id)
  where status = 'active';

create index if not exists sessions_account_created_idx
  on nova.sessions (account_id, created_at desc);

create index if not exists sessions_due_idx
  on nova.sessions (next_check_at)
  where status = 'active';

create index if not exists sessions_expired_idx
  on nova.sessions (account_id)
  where status = 'expired';

create table if not exists nova.credentials (
  account_id uuid primary key references nova.accounts(id) on delete cascade,
  password_sealed text not null,
  auto_relogin boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table nova.credentials is
  'Opt-in stored NJU password. AAD = nova:password:<account id>. Delete on logout/forget or invalid credentials.';

create table if not exists nova.events (
  id bigint generated always as identity primary key,
  account_id uuid references nova.accounts(id) on delete set null,
  session_id uuid references nova.sessions(id) on delete set null,
  event_type text not null,
  actor text not null default 'mcp',
  detail jsonb not null default '{}'::jsonb,
  occurred_at timestamptz not null default now()
);

create index if not exists events_account_occurred_idx
  on nova.events (account_id, occurred_at desc);

create index if not exists events_type_occurred_idx
  on nova.events (event_type, occurred_at desc);

-- NOTE (deferred): database roles/grants are intentionally not implemented in
-- this phase. The planned model is a dedicated owner role plus a least-privilege
-- application role restricted to schema nova; RLS is out of scope until the
-- permission contract is specified. See docs/database-permissions.md.
