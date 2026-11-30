CREATE SCHEMA IF NOT EXISTS nova;

CREATE TABLE nova.users (
  id uuid PRIMARY KEY,
  nju_sub text NOT NULL UNIQUE,
  identity jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(identity) = 'object'),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);

CREATE TABLE nova.nju_sessions (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES nova.users(id) ON DELETE CASCADE,
  castgc_envelope text NOT NULL,
  status text NOT NULL CHECK (status IN ('active', 'superseded', 'expired')),
  auth_time timestamptz NOT NULL,
  last_checked_at timestamptz NOT NULL,
  lease_owner text,
  lease_until timestamptz,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);

CREATE UNIQUE INDEX nju_sessions_one_active_per_user
  ON nova.nju_sessions (user_id)
  WHERE status = 'active';

CREATE INDEX nju_sessions_keepalive_due
  ON nova.nju_sessions (last_checked_at)
  WHERE status = 'active';

CREATE TABLE nova.login_states (
  id uuid PRIMARY KEY,
  state_hash text NOT NULL UNIQUE,
  purpose text NOT NULL,
  return_to text,
  user_id uuid REFERENCES nova.users(id) ON DELETE CASCADE,
  agent_session_id uuid,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz
);

CREATE INDEX login_states_expiry ON nova.login_states (expires_at);

CREATE TABLE nova.agents (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES nova.users(id) ON DELETE CASCADE,
  client_name text NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (user_id, client_name)
);

CREATE TABLE nova.agent_sessions (
  id uuid PRIMARY KEY,
  token_hash text NOT NULL UNIQUE,
  user_id uuid REFERENCES nova.users(id) ON DELETE CASCADE,
  agent_id uuid REFERENCES nova.agents(id) ON DELETE SET NULL,
  client_name text NOT NULL,
  created_at timestamptz NOT NULL,
  last_seen_at timestamptz,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);

CREATE INDEX agent_sessions_user ON nova.agent_sessions (user_id);

CREATE TABLE nova.oauth_clients (
  client_id text PRIMARY KEY,
  client_secret_hash text,
  client_name text NOT NULL,
  redirect_uris text[] NOT NULL,
  grant_types text[] NOT NULL,
  token_endpoint_auth_method text NOT NULL
    CHECK (token_endpoint_auth_method IN ('none', 'client_secret_basic', 'client_secret_post')),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  CHECK (cardinality(redirect_uris) > 0)
);

CREATE TABLE nova.oauth_authorization_codes (
  code_hash text PRIMARY KEY,
  client_id text NOT NULL REFERENCES nova.oauth_clients(client_id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES nova.users(id) ON DELETE CASCADE,
  redirect_uri text NOT NULL,
  code_challenge text NOT NULL,
  code_challenge_method text NOT NULL CHECK (code_challenge_method = 'S256'),
  scope text[] NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL
);

CREATE INDEX oauth_authorization_codes_expiry
  ON nova.oauth_authorization_codes (expires_at);

CREATE TABLE nova.oauth_tokens (
  id uuid PRIMARY KEY,
  token_hash text NOT NULL UNIQUE,
  kind text NOT NULL CHECK (kind IN ('access', 'refresh')),
  client_id text NOT NULL REFERENCES nova.oauth_clients(client_id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES nova.users(id) ON DELETE CASCADE,
  scope text[] NOT NULL,
  family_id uuid NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  replaced_by uuid,
  created_at timestamptz NOT NULL
);

CREATE INDEX oauth_tokens_user ON nova.oauth_tokens (user_id);
CREATE INDEX oauth_tokens_client ON nova.oauth_tokens (client_id);
CREATE INDEX oauth_tokens_family ON nova.oauth_tokens (family_id);

CREATE TABLE nova.managed_mcps (
  id uuid PRIMARY KEY,
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{0,63}$'),
  name text NOT NULL,
  audience text NOT NULL UNIQUE CHECK (char_length(audience) <= 200),
  upstream_url text NOT NULL,
  description text NOT NULL DEFAULT '',
  allowed_scopes text[] NOT NULL,
  required_attributes jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(required_attributes) = 'object'),
  status text NOT NULL CHECK (status IN ('published', 'disabled')),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);

CREATE TABLE nova.managed_mcp_installations (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES nova.users(id) ON DELETE CASCADE,
  principal_kind text NOT NULL CHECK (principal_kind IN ('agent', 'oauth_client')),
  principal_id text NOT NULL,
  managed_mcp_id uuid NOT NULL REFERENCES nova.managed_mcps(id) ON DELETE CASCADE,
  scopes text[] NOT NULL,
  created_at timestamptz NOT NULL,
  revoked_at timestamptz,
  UNIQUE (user_id, principal_kind, principal_id, managed_mcp_id)
);

CREATE INDEX managed_mcp_installations_user
  ON nova.managed_mcp_installations (user_id);

CREATE TABLE nova.managed_mcp_sessions (
  session_hash text PRIMARY KEY,
  managed_mcp_id uuid NOT NULL REFERENCES nova.managed_mcps(id) ON DELETE CASCADE,
  installation_id uuid NOT NULL REFERENCES nova.managed_mcp_installations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES nova.users(id) ON DELETE CASCADE,
  principal_kind text NOT NULL CHECK (principal_kind IN ('agent', 'oauth_client')),
  principal_id text NOT NULL,
  upstream_session_envelope text NOT NULL,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);

CREATE INDEX managed_mcp_sessions_installation
  ON nova.managed_mcp_sessions (installation_id);

CREATE TABLE nova.data_cache (
  cache_key text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES nova.users(id) ON DELETE CASCADE,
  principal_kind text NOT NULL,
  principal_id text NOT NULL,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL
);

CREATE INDEX data_cache_expiry ON nova.data_cache (expires_at);

CREATE TABLE nova.audit_events (
  id bigserial PRIMARY KEY,
  user_id uuid REFERENCES nova.users(id) ON DELETE SET NULL,
  principal_kind text,
  principal_id text,
  event text NOT NULL,
  managed_mcp_id uuid REFERENCES nova.managed_mcps(id) ON DELETE SET NULL,
  namespace text,
  resource text,
  status text NOT NULL CHECK (status IN ('ok', 'error')),
  duration_ms integer NOT NULL,
  size_bytes bigint,
  error_code text,
  created_at timestamptz NOT NULL
);

CREATE INDEX audit_events_user_time ON nova.audit_events (user_id, created_at DESC);
CREATE INDEX audit_events_resource_time
  ON nova.audit_events (namespace, resource, created_at DESC);
