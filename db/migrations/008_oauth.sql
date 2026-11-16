-- 008_oauth.sql
-- OAuth 2.1 authorization-server state for MCP hosts that cannot use a
-- browser-opened Agent login link.
--
-- Everything here is bearer-credential material: only keyed hashes are stored.
-- Clients are public (PKCE S256, no client secret), so a leaked database cannot
-- be replayed as a client or as a user token.

create table if not exists nova.oauth_clients (
  client_id text primary key,
  client_name text,
  redirect_uris text[] not null,
  grant_types text[] not null default array['authorization_code', 'refresh_token']::text[],
  response_types text[] not null default array['code']::text[],
  token_endpoint_auth_method text not null default 'none',
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  constraint oauth_clients_client_name_length
    check (client_name is null or char_length(client_name) <= 200),
  constraint oauth_clients_redirect_uris_count
    check (cardinality(redirect_uris) between 1 and 10),
  constraint oauth_clients_public_only
    check (token_endpoint_auth_method = 'none')
);

comment on table nova.oauth_clients is
  'Dynamically registered MCP OAuth clients. Public clients only; no client secret is stored.';

create table if not exists nova.oauth_authorization_codes (
  id uuid primary key default gen_random_uuid(),
  code_hash bytea not null unique,
  client_id text not null references nova.oauth_clients(client_id) on delete cascade,
  user_id uuid not null references nova.users(id) on delete cascade,
  redirect_uri text not null,
  code_challenge text not null,
  scopes text[] not null default '{}'::text[],
  resource text,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  consumed_at timestamptz,
  constraint oauth_authorization_codes_redirect_uri_length
    check (char_length(redirect_uri) between 1 and 2048),
  constraint oauth_authorization_codes_challenge_length
    check (char_length(code_challenge) between 43 and 128),
  constraint oauth_authorization_codes_resource_length
    check (resource is null or char_length(resource) <= 2048)
);

comment on table nova.oauth_authorization_codes is
  'Short-lived, one-time authorization codes. Only the keyed code hash is stored.';

create index if not exists oauth_authorization_codes_expires_idx
  on nova.oauth_authorization_codes (expires_at)
  where consumed_at is null;

create table if not exists nova.oauth_tokens (
  id uuid primary key default gen_random_uuid(),
  token_hash bytea not null unique,
  token_type text not null,
  client_id text not null references nova.oauth_clients(client_id) on delete cascade,
  user_id uuid not null references nova.users(id) on delete cascade,
  scopes text[] not null default '{}'::text[],
  resource text,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  last_used_at timestamptz,
  constraint oauth_tokens_type_check check (token_type in ('access', 'refresh')),
  constraint oauth_tokens_resource_length
    check (resource is null or char_length(resource) <= 2048)
);

comment on table nova.oauth_tokens is
  'Opaque OAuth access and refresh tokens. Only the keyed token hash is stored; raw tokens never reach the database.';

create index if not exists oauth_tokens_user_live_idx
  on nova.oauth_tokens (user_id, client_id, created_at desc)
  where revoked_at is null;

create index if not exists oauth_tokens_client_live_idx
  on nova.oauth_tokens (client_id, created_at desc)
  where revoked_at is null;

create index if not exists oauth_tokens_expires_idx
  on nova.oauth_tokens (expires_at)
  where revoked_at is null;
