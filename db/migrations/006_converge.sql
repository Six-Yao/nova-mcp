-- 006_converge.sql
-- Collapse the v0.2 agent/token/login-request model into the v2 model:
--   users, nju_sessions, connections, events
--
-- A CAS principal is now stored on users directly. A user can still have many
-- independent connections (one per MCP host/agent), but there is exactly one
-- live NJU session per user. Existing PATs are copied into connections so a
-- deployed client does not lose access during the upgrade.

alter table nova.users
  add column if not exists username text,
  add column if not exists identity jsonb not null default '{}'::jsonb,
  add column if not exists identity_fetched_at timestamptz;

-- Copy the newest NJU account for each user. v0.2 normally has one, but the
-- ordering keeps the migration deterministic for old multi-account installs.
with ranked as (
  select a.*,
         row_number() over (
           partition by a.user_id
           order by exists (
                      select 1
                        from nova.nju_sessions s
                       where s.account_id = a.id
                         and s.status in ('active', 'expired')
                    ) desc,
                    a.updated_at desc,
                    a.created_at desc,
                    a.id desc
         ) as position
    from nova.nju_accounts a
)
update nova.users u
   set username = r.username,
       display_name = coalesce(
         nullif(r.identity->>'displayName', ''),
         nullif(r.identity->>'cn', ''),
         nullif(r.identity->>'name', ''),
         nullif(r.display_name, ''),
         u.display_name
       ),
       identity = r.identity,
       identity_fetched_at = r.identity_fetched_at,
       updated_at = now()
  from ranked r
 where r.user_id = u.id
   and r.position = 1;

create unique index if not exists users_username_lower_key
  on nova.users (lower(username));

alter table nova.users
  add constraint users_username_not_blank
  check (username is null or btrim(username) <> '');

-- Collapse duplicate live sessions before replacing the per-account invariant
-- with a per-user invariant.
with ranked as (
  select id,
         row_number() over (
           partition by user_id
           order by (status = 'active') desc, created_at desc, id desc
         ) as position
    from nova.nju_sessions
   where status in ('active', 'expired')
)
update nova.nju_sessions s
   set status = 'superseded',
       lease_owner = null,
       lease_until = null,
       next_check_at = null,
       backoff_until = null,
       updated_at = now()
  from ranked r
 where s.id = r.id
   and r.position > 1;

drop index if exists nova.nju_sessions_one_live_per_account;
drop index if exists nova.nju_sessions_user_idx;
alter table nova.nju_sessions drop constraint if exists nju_sessions_account_id_fkey;
alter table nova.nju_sessions drop column if exists account_id;
alter table nova.nju_sessions alter column id set default gen_random_uuid();

create unique index if not exists nju_sessions_one_live_per_user
  on nova.nju_sessions (user_id)
  where status in ('active', 'expired');

create index if not exists nju_sessions_user_created_idx
  on nova.nju_sessions (user_id, created_at desc);

-- Connections replace agents + agent_tokens. The raw token is never stored.
create table if not exists nova.connections (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references nova.users(id) on delete cascade,
  name text not null default '默认连接',
  token_hash bytea not null unique,
  token_prefix text not null,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  expires_at timestamptz,
  revoked_at timestamptz,
  constraint connections_name_not_blank check (btrim(name) <> ''),
  constraint connections_name_length check (char_length(name) <= 80)
);

create index if not exists connections_user_created_idx
  on nova.connections (user_id, created_at desc);

create index if not exists connections_live_idx
  on nova.connections (token_hash)
  where revoked_at is null;

comment on table nova.connections is
  'One bearer token per MCP host/agent. Only a keyed hash is stored; the raw token is shown once.';

-- Preserve existing access by copying one live PAT per user into connections.
insert into nova.connections (user_id, name, token_hash, token_prefix, created_at, last_used_at, expires_at)
select distinct on (a.user_id)
       a.user_id,
       coalesce(nullif(a.name, ''), '迁移连接'),
       t.token_hash,
       t.token_prefix,
       t.created_at,
       t.last_used_at,
       t.expires_at
  from nova.agent_tokens t
  join nova.agents a on a.id = t.agent_id
 where t.revoked_at is null
   and (t.expires_at is null or t.expires_at > now())
 order by a.user_id, t.created_at desc
on conflict (token_hash) do nothing;

-- Events keep their history, but the old account/agent columns no longer
-- identify anything in v2. Connections become the per-agent audit dimension.
drop index if exists nova.events_account_occurred_idx;
alter table nova.events drop constraint if exists events_account_id_fkey;
alter table nova.events drop constraint if exists events_agent_id_fkey;
alter table nova.events drop column if exists account_id;
alter table nova.events drop column if exists agent_id;
alter table nova.events add column if not exists connection_id uuid
  references nova.connections(id) on delete set null;

create index if not exists events_connection_occurred_idx
  on nova.events (connection_id, occurred_at desc);

-- Drop the v0.2-only tables after their data has been copied.
drop table if exists nova.nju_credentials;
drop table if exists nova.auth_requests;
drop table if exists nova.portal_sessions;
drop table if exists nova.agent_tokens;
drop table if exists nova.agents;
drop table if exists nova.nju_accounts;

-- v0.1 tables, copied by 003 into the v0.2 tables above and now superseded.
drop table if exists nova.credentials;
drop table if exists nova.sessions;
drop table if exists nova.accounts;

comment on table nova.users is
  'One row per Nova user. The NJU principal is users.username; identity holds released CAS attributes.';
comment on table nova.nju_sessions is
  'Encrypted CASTGC state. At most one active/expired session per user.';
