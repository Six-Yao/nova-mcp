-- 011_people_self_access.sql
--
-- The gateway needs one read-only, SECURITY DEFINER lookup to discover whether
-- a person currently has an enabled child role. It must not be able to read
-- people.db_principal directly, and it must not create or re-enable a role just
-- because someone asked to read their own profile.
--
-- Existing objects from 010 (the self views and ensure_principal) are owned by
-- NOLOGIN roles after db/grants.sql has run. PostgreSQL therefore does not let
-- nova_migrator replace them in a later migration on an existing database.
-- Their policy changes live in db/grants.sql, which the bootstrap superuser
-- runs after every migration and which reclaims ownership first. This migration
-- only adds the new function; that object is still owned by nova_migrator here.

create or replace function people.principal_for_person(p_person_id uuid)
returns name
language sql
stable
security definer
set search_path = pg_catalog, people
as $$
  select dp.role_name
  from people.db_principal dp
  join people.person p on p.person_id = dp.person_id
  where dp.person_id = p_person_id
    and dp.enabled
    and p.status = 'active'
    and dp.role_name::text ~ '^u_[0-9a-f]{32}$'
$$;

comment on function people.principal_for_person(uuid) is
  'Returns the opaque child role only when the person is active and the principal is enabled. It never provisions or re-enables a role.';

revoke all on function people.principal_for_person(uuid) from public;
