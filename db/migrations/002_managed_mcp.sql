-- Managed MCP catalog and per-principal installations.
--
-- A managed MCP is a downstream Streamable HTTP MCP server. Each published row
-- gets its own gateway path `/mcp/<slug>`; the upstream URL is never exposed to
-- browsers. Installation is keyed by the stable principal (persistent Agent or
-- OAuth client) rather than only by the human user, so two Agents belonging to
-- the same person do not share an authorization by accident.

-- Persistent Agents are unique by (user, name). The application creates the row
-- on the first successful Agent login and reuses it on every later session.
--
-- Older builds could create duplicate live Agents with the same name. Keep the
-- oldest row as canonical, move its sessions over, and revoke the duplicates
-- before the unique index is created; otherwise the migration would abort on a
-- database that predates the persistent-Agent invariant.
with ranked as (
  select id,
         user_id,
         lower(name) as normalized_name,
         first_value(id) over (
           partition by user_id, lower(name)
           order by created_at, id
         ) as keep_id,
         row_number() over (
           partition by user_id, lower(name)
           order by created_at, id
         ) as rn
    from nova.agents
   where revoked_at is null
)
update nova.agent_sessions s
   set agent_id = r.keep_id
  from ranked r
 where s.agent_id = r.id
   and r.rn > 1;

with ranked as (
  select id,
         row_number() over (
           partition by user_id, lower(name)
           order by created_at, id
         ) as rn
    from nova.agents
   where revoked_at is null
)
update nova.agents a
   set revoked_at = now()
  from ranked r
 where a.id = r.id
   and r.rn > 1;

create unique index agents_user_name_live_uidx
  on nova.agents (user_id, lower(name))
  where revoked_at is null;

create table nova.managed_mcps (
  id uuid primary key default gen_random_uuid(),
  slug text not null,
  name text not null,
  description text not null default '',
  audience text not null,
  upstream_url text not null,
  allowed_scopes text[] not null default '{}',
  required_attributes jsonb not null default '{}'::jsonb,
  status text not null default 'published',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint managed_mcps_slug_check
    check (slug ~ '^[a-z0-9][a-z0-9-]{0,63}$'),
  constraint managed_mcps_name_check
    check (length(name) between 1 and 80),
  constraint managed_mcps_description_check
    check (length(description) <= 2000),
  constraint managed_mcps_audience_check
    check (length(audience) between 1 and 200),
  constraint managed_mcps_upstream_url_check
    check (upstream_url ~ '^https?://'),
  constraint managed_mcps_scopes_check
    check (cardinality(allowed_scopes) <= 32),
  constraint managed_mcps_attributes_check
    check (jsonb_typeof(required_attributes) = 'object'),
  constraint managed_mcps_status_check
    check (status in ('published', 'disabled'))
);

comment on table nova.managed_mcps is
  'Downstream MCP registry. published rows are exposed at /mcp/<slug>; upstream_url is server-side only.';
comment on column nova.managed_mcps.audience is
  'Assertion aud value expected by the downstream MCP; unique to prevent confused-deputy mistakes.';
comment on column nova.managed_mcps.required_attributes is
  'JSON object of required user identity attributes. Every key must match at least one listed value.';

create unique index managed_mcps_slug_key on nova.managed_mcps (slug);
create unique index managed_mcps_audience_key on nova.managed_mcps (audience);

-- An installation is the explicit authorization for one Agent or one OAuth
-- client by one user. OAuth client ids are global, so user_id is part of the
-- uniqueness key; otherwise one user's install would authorize another user's
-- token for the same client. Revocation is soft (revoked_at) so audit history
-- and reinstall work without deleting rows.
create table nova.managed_mcp_installations (
  id uuid primary key default gen_random_uuid(),
  managed_mcp_id uuid not null references nova.managed_mcps(id) on delete cascade,
  user_id uuid not null references nova.users(id) on delete cascade,
  principal_kind text not null,
  principal_id text not null,
  scopes text[] not null default '{}',
  installed_at timestamptz not null default now(),
  revoked_at timestamptz,
  constraint managed_mcp_installations_principal_kind_check
    check (principal_kind in ('agent', 'oauth_client')),
  constraint managed_mcp_installations_principal_id_check
    check (length(principal_id) between 1 and 200),
  constraint managed_mcp_installations_scopes_check
    check (cardinality(scopes) <= 32)
);

comment on table nova.managed_mcp_installations is
  'Explicit per-Agent / per-OAuth-client grants. The proxy checks an active row on every request.';

create unique index managed_mcp_installations_active_key
  on nova.managed_mcp_installations
    (user_id, managed_mcp_id, principal_kind, principal_id)
  where revoked_at is null;
create index managed_mcp_installations_user_idx
  on nova.managed_mcp_installations (user_id, revoked_at);

-- Proxy transport sessions. token_hash is the keyed hash of either the raw
-- Nova Agent-session token (session mode) or a dedicated proxy-session token
-- (OAuth mode). The upstream Mcp-Session-Id is sealed by the application so a
-- database dump does not hand over downstream sessions.
create table nova.managed_mcp_sessions (
  id uuid primary key,
  token_hash bytea not null,
  managed_mcp_id uuid not null references nova.managed_mcps(id) on delete cascade,
  user_id uuid not null references nova.users(id) on delete cascade,
  agent_session_id uuid references nova.agent_sessions(id) on delete cascade,
  oauth_client_id text,
  principal_kind text not null,
  principal_id text not null,
  upstream_session_sealed text,
  created_at timestamptz not null default now(),
  last_used_at timestamptz not null default now(),
  expires_at timestamptz not null,
  constraint managed_mcp_sessions_principal_kind_check
    check (principal_kind in ('agent', 'oauth_client')),
  constraint managed_mcp_sessions_identity_check
    check (
      (principal_kind = 'agent' and agent_session_id is not null and oauth_client_id is null)
      or
      (principal_kind = 'oauth_client' and agent_session_id is null and oauth_client_id is not null)
    )
);

comment on table nova.managed_mcp_sessions is
  'Short-lived gateway-to-upstream MCP session mapping. Rows are deleted on DELETE or expiry.';

create unique index managed_mcp_sessions_token_key
  on nova.managed_mcp_sessions (token_hash, managed_mcp_id);
create index managed_mcp_sessions_principal_idx
  on nova.managed_mcp_sessions (user_id, managed_mcp_id, principal_kind, principal_id);
create index managed_mcp_sessions_agent_session_idx
  on nova.managed_mcp_sessions (agent_session_id);
create index managed_mcp_sessions_expires_idx
  on nova.managed_mcp_sessions (expires_at);
