-- grants.sql
-- Apply after every migration batch, as the cluster bootstrap superuser:
--
--   psql "postgres://ADMIN@db:5432/nova_mcp" -v ON_ERROR_STOP=1 -f db/grants.sql
--
-- This file is deliberately separate from migrations: it changes ownership and
-- privileges, and it owns the policy DDL for existing people views/functions.
-- Re-running it is safe and is part of every deploy. It must be a superuser
-- because the second run has to reclaim objects already owned by the NOLOGIN
-- people_view_owner/people_provisioner roles before replacing and transferring
-- them again. The baseline creates the initial objects; this file owns their
-- policy DDL. The running application never receives this credential.

\set ON_ERROR_STOP on

revoke all on schema nova from public;
revoke all on all tables in schema nova from public;
revoke all on all sequences in schema nova from public;
revoke all on all functions in schema nova from public;

grant usage on schema nova to nova_gateway, nova_readonly;

-- The gateway needs ordinary DML on application tables. DELETE is listed
-- explicitly for the cleanup paths (expired OAuth/agent state); a new table
-- does not receive DELETE by default.
grant select, insert, update on all tables in schema nova to nova_gateway;
grant delete on
  nova.oauth_authorization_codes,
  nova.oauth_tokens,
  nova.oauth_clients,
  nova.agent_login_requests,
  nova.agent_sessions,
  nova.managed_mcp_sessions
to nova_gateway;
grant usage, select on all sequences in schema nova to nova_gateway;

revoke all on nova.schema_migrations from nova_gateway;

-- Future tables created by the migration role get runtime DML without a second
-- manual grant. DELETE remains opt-in, as above.
alter default privileges for role nova_migrator in schema nova
  grant select, insert, update on tables to nova_gateway;
alter default privileges for role nova_migrator in schema nova
  grant usage, select on sequences to nova_gateway;

-- Curated break-glass views. nova_readonly never receives base-table access, so
-- the sealed CASTGC, token/code hashes, IP hashes and raw identity blob stay
-- out of reach even for a human using the read-only account.
create or replace view nova.v_readonly_users
with (security_barrier = true)
as
select id,
       username,
       display_name,
       status,
       created_at,
       updated_at,
       last_seen_at
from nova.users;

create or replace view nova.v_readonly_sessions
with (security_barrier = true)
as
select id,
       user_id,
       source,
       status,
       cookie_expires_at,
       issued_at,
       last_verified_at,
       last_used_at,
       last_error_code,
       next_check_at,
       created_at,
       updated_at
from nova.nju_sessions;

revoke all on nova.v_readonly_users, nova.v_readonly_sessions from public;
grant select on nova.v_readonly_users, nova.v_readonly_sessions to nova_readonly;

-- People base tables stay invisible to the runtime and to app_user. The view
-- owner gets exactly the SELECT/DML needed by the projection functions and the
-- self views.
--
-- Re-assert migrator ownership first: this script is re-run after every
-- migration, and on a second run the functions/views may already belong to the
-- NOLOGIN owners. A superuser can take them back, revoke PUBLIC EXECUTE, then
-- hand them out again.
alter function people.sync_person_from_user() owner to nova_migrator;
alter function people.record_identity(uuid, jsonb) owner to nova_migrator;
alter function people.ensure_principal(uuid) owner to nova_migrator;
alter function people.principal_for_person(uuid) owner to nova_migrator;
alter view people.v_self_profile owner to nova_migrator;
alter view people.v_self_contact owner to nova_migrator;
alter view people.v_self_identity owner to nova_migrator;

revoke all on schema people from public;
revoke all on all tables in schema people from public;
revoke all on all sequences in schema people from public;
revoke all on all functions in schema people from public;

grant usage on schema people to
  nova_gateway, app_user, people_view_owner, people_provisioner;

-- Policy DDL for the people objects created by the baseline lives here, not in
-- the baseline itself. By the time this file runs, those objects belong to
-- NOLOGIN roles; the superuser has just reclaimed them above, so it can replace
-- them without changing ownership.
-- ensure_principal provisions the child role on first login, but it must never
-- re-enable a principal an administrator disabled. Revocation is therefore a
-- durable database state, not something the next login can undo.
create or replace function people.ensure_principal(p_person_id uuid)
returns name
language plpgsql
security definer
set search_path = pg_catalog, people
as $$
declare
  v_role name;
  v_existing name;
  v_expected name;
  v_status text;
begin
  perform pg_catalog.pg_advisory_xact_lock(hashtextextended(p_person_id::text, 0));

  select status into v_status
  from people.person
  where person_id = p_person_id;

  if not found then
    raise exception 'people.person % does not exist', p_person_id using errcode = 'P0002';
  end if;
  if v_status <> 'active' then
    raise exception 'people.person % is disabled', p_person_id using errcode = '42501';
  end if;

  if not exists (select 1 from pg_catalog.pg_roles where rolname = 'app_user')
     or not exists (select 1 from pg_catalog.pg_roles where rolname = 'nova_gateway') then
    raise exception 'people bootstrap roles are missing' using errcode = '42501';
  end if;

  v_expected := ('u_' || replace(p_person_id::text, '-', ''))::name;

  select role_name into v_existing
  from people.db_principal
  where person_id = p_person_id;

  if found then
    if v_existing <> v_expected then
      raise exception 'people.db_principal role for % does not match its opaque id', p_person_id
        using errcode = '42501';
    end if;
    v_role := v_existing;
  else
    v_role := v_expected;
  end if;

  if not exists (select 1 from pg_catalog.pg_roles where rolname = v_role) then
    execute format(
      'create role %I nologin inherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls',
      v_role
    );
  end if;

  execute format('grant app_user to %I', v_role);
  execute format('grant %I to nova_gateway', v_role);

  -- First login creates the mapping. A conflict means the mapping already
  -- exists: leave both enabled and every other administrative column alone.
  insert into people.db_principal (role_name, person_id, enabled)
  values (v_role, p_person_id, true)
  on conflict (person_id) do nothing;

  return v_role;
end;
$$;

create or replace view people.v_self_profile
with (security_barrier = true)
as
select p.person_id,
       p.username,
       pr.display_name,
       pr.department,
       p.status,
       p.updated_at
from people.person p
left join people.person_profile pr on pr.person_id = p.person_id
where p.status = 'active'
  and p.person_id = (
    select dp.person_id
    from people.db_principal dp
    where dp.role_name = current_user::name
      and dp.enabled
  );

create or replace view people.v_self_contact
with (security_barrier = true)
as
select c.person_id,
       c.email,
       c.phone,
       c.updated_at
from people.person_contact c
join people.person p on p.person_id = c.person_id
where p.status = 'active'
  and c.person_id = (
    select dp.person_id
    from people.db_principal dp
    where dp.role_name = current_user::name
      and dp.enabled
  );

create or replace view people.v_self_identity
with (security_barrier = true)
as
select i.person_id,
       i.kind,
       i.value,
       i.updated_at
from people.person_identity i
join people.person p on p.person_id = i.person_id
where p.status = 'active'
  and i.person_id = (
    select dp.person_id
    from people.db_principal dp
    where dp.role_name = current_user::name
      and dp.enabled
  )
order by i.kind;

grant select on
  people.person,
  people.person_profile,
  people.person_contact,
  people.person_identity,
  people.db_principal
to people_view_owner;

grant insert, update on people.person to people_view_owner;
grant insert, update on people.person_profile to people_view_owner;
grant insert, update on people.person_contact to people_view_owner;
grant insert, update, delete on people.person_identity to people_view_owner;

grant select on people.person to people_provisioner;
grant select, insert, update on people.db_principal to people_provisioner;

alter function people.sync_person_from_user() owner to people_view_owner;
alter function people.record_identity(uuid, jsonb) owner to people_view_owner;

-- Ownership transfer requires the new owner to hold CREATE on the schema at
-- the moment of the transfer. The provisioner does not need it afterwards.
grant create on schema people to people_provisioner;
alter function people.ensure_principal(uuid) owner to people_provisioner;
alter function people.principal_for_person(uuid) owner to people_provisioner;
revoke create on schema people from people_provisioner;

alter view people.v_self_profile owner to people_view_owner;
alter view people.v_self_contact owner to people_view_owner;
alter view people.v_self_identity owner to people_view_owner;

-- The only people tables app_user can read are the security-barrier self views.
-- There is intentionally no grant on people.person* or people.db_principal.
grant select on
  people.v_self_profile,
  people.v_self_contact,
  people.v_self_identity
to app_user;

grant execute on function people.sync_person_from_user() to nova_gateway;
grant execute on function people.record_identity(uuid, jsonb) to nova_gateway;
grant execute on function people.ensure_principal(uuid) to nova_gateway;
grant execute on function people.principal_for_person(uuid) to nova_gateway;

\echo 'grants applied'
