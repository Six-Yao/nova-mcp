-- 007_agent_sessions.sql
-- Give each MCP client its own server-side authorization session.
--
-- A raw Mcp-Session-Id is issued by `initialize` and sent back by the host on
-- every later request. Only its keyed hash is stored. `user_id` stays null
-- until the user completes the browser CAS login opened by nju_login.

alter table nova.nju_sessions
  alter column castgc_sealed drop not null;

-- CASTGC is no longer usable once a session left the live set. Clear old
-- ciphertext instead of retaining it forever.
update nova.nju_sessions
   set castgc_sealed = null
 where status in ('invalid', 'logged_out', 'superseded')
   and castgc_sealed is not null;

create table if not exists nova.agent_sessions (
  id uuid primary key default gen_random_uuid(),
  session_hash bytea not null unique,
  user_id uuid references nova.users(id) on delete cascade,
  client_name text,
  client_version text,
  user_agent text,
  ip_hash text,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  expires_at timestamptz not null,
  logged_out_at timestamptz,
  revoked_at timestamptz,
  constraint agent_sessions_client_name_length
    check (client_name is null or char_length(client_name) <= 200),
  constraint agent_sessions_client_version_length
    check (client_version is null or char_length(client_version) <= 200),
  constraint agent_sessions_user_agent_length
    check (user_agent is null or char_length(user_agent) <= 1000),
  constraint agent_sessions_ip_hash_length
    check (ip_hash is null or char_length(ip_hash) <= 128)
);

create index if not exists agent_sessions_user_live_idx
  on nova.agent_sessions (user_id, last_seen_at desc)
  where user_id is not null and revoked_at is null;

create index if not exists agent_sessions_expires_idx
  on nova.agent_sessions (expires_at)
  where revoked_at is null;

comment on table nova.agent_sessions is
  'One MCP transport session per Agent. The raw Mcp-Session-Id is never stored; user_id is set only after browser CAS login.';

create table if not exists nova.agent_login_requests (
  id uuid primary key default gen_random_uuid(),
  state_hash bytea not null unique,
  agent_session_id uuid not null
    references nova.agent_sessions(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  consumed_at timestamptz,
  ip_hash text,
  user_agent text,
  constraint agent_login_requests_ip_hash_length
    check (ip_hash is null or char_length(ip_hash) <= 128),
  constraint agent_login_requests_user_agent_length
    check (user_agent is null or char_length(user_agent) <= 1000)
);

create index if not exists agent_login_requests_session_idx
  on nova.agent_login_requests (agent_session_id, created_at desc);

comment on table nova.agent_login_requests is
  'Short-lived, one-time browser login state bound to one agent_sessions row. Only the keyed state hash is stored.';

alter table nova.events add column if not exists agent_session_id uuid
  references nova.agent_sessions(id) on delete set null;

create index if not exists events_agent_session_occurred_idx
  on nova.events (agent_session_id, occurred_at desc);
