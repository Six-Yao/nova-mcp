-- 010_people.sql
-- People-domain projection over the authenticated users.
--
-- The MCP process is the only database client. It never exposes SQL to the
-- model: fixed tools return structured values, and any future people-data
-- read must go through the security-barrier self views below. Those views
-- compare the effective role (the per-person child role selected by the
-- gateway with SET LOCAL ROLE) with people.db_principal. A gateway that has
-- not selected a child role sees zero rows; a caller with no enabled mapping
-- also sees zero rows.
--
-- Base tables are intentionally not readable by app_user or nova_gateway.
-- db/grants.sql grants only the three self views to app_user and gives the
-- dedicated view owner the underlying SELECT privilege.

create schema if not exists people;

comment on schema people is
  'People-domain data. Access must be through the security-barrier self views, never base tables.';

create table if not exists people.person (
  person_id uuid primary key references nova.users(id) on delete cascade,
  username text,
  status text not null default 'active',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint person_username_not_blank check (username is null or btrim(username) <> ''),
  constraint person_status_check check (status in ('active', 'disabled'))
);

comment on table people.person is
  'One person per Nova user. person_id deliberately equals nova.users.id so no second identity namespace exists.';

create unique index if not exists person_username_lower_key
  on people.person (lower(username))
  where username is not null;

create table if not exists people.person_profile (
  person_id uuid primary key references people.person(person_id) on delete cascade,
  display_name text,
  department text,
  updated_at timestamptz not null default now(),
  constraint person_profile_display_name_length check (
    display_name is null or char_length(display_name) <= 200
  ),
  constraint person_profile_department_length check (
    department is null or char_length(department) <= 200
  )
);

create table if not exists people.person_contact (
  person_id uuid primary key references people.person(person_id) on delete cascade,
  email text,
  phone text,
  updated_at timestamptz not null default now(),
  constraint person_contact_email_length check (email is null or char_length(email) <= 320),
  constraint person_contact_phone_length check (phone is null or char_length(phone) <= 64)
);

create table if not exists people.person_identity (
  person_id uuid not null references people.person(person_id) on delete cascade,
  kind text not null,
  value text not null,
  updated_at timestamptz not null default now(),
  primary key (person_id, kind),
  constraint person_identity_kind_not_blank check (btrim(kind) <> ''),
  constraint person_identity_kind_length check (char_length(kind) <= 100),
  constraint person_identity_value_length check (char_length(value) <= 2000)
);

comment on table people.person_identity is
  'Released CAS attributes, self-readable only. This is not an authentication source.';

create table if not exists people.db_principal (
  role_name name primary key,
  person_id uuid not null unique references people.person(person_id) on delete cascade,
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint db_principal_role_name_format check (role_name::text ~ '^u_[0-9a-f]{32}$')
);

comment on table people.db_principal is
  'Maps an opaque NOLOGIN child role to one person. Role names must not encode a student or staff number.';
comment on column people.db_principal.role_name is
  'Opaque u_<32 hex> name. The gateway may SET LOCAL ROLE to this role for one transaction.';

-- Backfill existing users before the trigger is installed. A fresh database
-- has no users yet; a deployed database may have many.
insert into people.person (person_id, username, status, created_at, updated_at)
select id, username, status, created_at, updated_at
from nova.users
on conflict (person_id) do update
  set username = excluded.username,
      status = excluded.status,
      updated_at = now();

insert into people.person_profile (person_id, display_name)
select id, display_name
from nova.users
on conflict (person_id) do update
  set display_name = coalesce(excluded.display_name, people.person_profile.display_name),
      updated_at = now();

-- Keep the projection current without giving the runtime role direct DML on
-- people tables. The function owner (people_view_owner) has only the narrow
-- INSERT/UPDATE privileges granted in db/grants.sql.
create or replace function people.sync_person_from_user()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, people
as $$
begin
  insert into people.person (person_id, username, status)
  values (new.id, new.username, new.status)
  on conflict (person_id) do update
    set username = excluded.username,
        status = excluded.status,
        updated_at = now();

  insert into people.person_profile (person_id, display_name)
  values (new.id, new.display_name)
  on conflict (person_id) do update
    set display_name = coalesce(excluded.display_name, people.person_profile.display_name),
        updated_at = now();

  return new;
end;
$$;

drop trigger if exists users_sync_person on nova.users;
create trigger users_sync_person
after insert or update of username, display_name, status on nova.users
for each row execute function people.sync_person_from_user();

-- Replace the self identity snapshot every time CAS releases attributes. The
-- gateway calls this with the authenticated user's id; it is never called with
-- a caller-supplied person id.
create or replace function people.record_identity(p_person_id uuid, p_identity jsonb)
returns void
language plpgsql
security definer
set search_path = pg_catalog, people
as $$
begin
  if p_identity is null or jsonb_typeof(p_identity) <> 'object' then
    return;
  end if;
  if not exists (select 1 from people.person where person_id = p_person_id) then
    return;
  end if;

  delete from people.person_identity where person_id = p_person_id;
  insert into people.person_identity (person_id, kind, value)
  select p_person_id, left(key, 100), left(value, 2000)
  from jsonb_each_text(p_identity)
  where btrim(key) <> '' and btrim(value) <> '';

  insert into people.person_profile (person_id, display_name, department, updated_at)
  values (
    p_person_id,
    null,
    nullif(left(coalesce(
      p_identity ->> 'dept',
      p_identity ->> 'department',
      p_identity ->> '院系',
      ''
    ), 200), ''),
    now()
  )
  on conflict (person_id) do update
    set department = coalesce(excluded.department, people.person_profile.department),
        updated_at = now();

  insert into people.person_contact (person_id, email, phone, updated_at)
  values (
    p_person_id,
    nullif(left(coalesce(p_identity ->> 'email', p_identity ->> 'mail', ''), 320), ''),
    nullif(left(coalesce(
      p_identity ->> 'phone',
      p_identity ->> 'mobile',
      p_identity ->> 'telephone',
      ''
    ), 64), ''),
    now()
  )
  on conflict (person_id) do update
    set email = coalesce(excluded.email, people.person_contact.email),
        phone = coalesce(excluded.phone, people.person_contact.phone),
        updated_at = now();
end;
$$;

-- Provision the opaque child role the first time a person logs in. This is
-- the only controlled role-creation path. The function is owned by a dedicated
-- NOLOGIN role with CREATEROLE and no table access beyond db_principal.
-- If the deployment has not been bootstrapped, return NULL instead of failing
-- login: the self views then fail closed rather than exposing base tables.
create or replace function people.ensure_principal(p_person_id uuid)
returns name
language plpgsql
security definer
set search_path = pg_catalog, people
as $$
declare
  v_role name;
  v_existing name;
  v_status text;
begin
  -- Serialize first-login provisioning for this person without requiring
  -- UPDATE on people.person. The advisory lock is transaction-scoped.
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
    return null;
  end if;

  select role_name into v_existing
  from people.db_principal
  where person_id = p_person_id;

  if found then
    v_role := v_existing;
  else
    v_role := ('u_' || replace(p_person_id::text, '-', ''))::name;
  end if;

  if not exists (select 1 from pg_catalog.pg_roles where rolname = v_role) then
    execute format('create role %I nologin', v_role);
  end if;

  execute format('grant app_user to %I', v_role);
  execute format('grant %I to nova_gateway', v_role);

  insert into people.db_principal (role_name, person_id, enabled)
  values (v_role, p_person_id, true)
  on conflict (person_id) do update
    set enabled = true,
        updated_at = now();

  return v_role;
end;
$$;

-- Security-barrier self views. They intentionally use current_user, not a
-- query parameter: the gateway selects the child role with SET LOCAL ROLE in
-- the same transaction. An unselected gateway has no matching db_principal row
-- and therefore reads zero rows.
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
join people.person_profile pr on pr.person_id = p.person_id
where p.person_id = (
  select dp.person_id
  from people.db_principal dp
  where dp.role_name = current_user::name
    and dp.enabled
);

comment on view people.v_self_profile is
  'The authenticated person may read only their own profile. No parameter can select another person.';

create or replace view people.v_self_contact
with (security_barrier = true)
as
select c.person_id,
       c.email,
       c.phone,
       c.updated_at
from people.person_contact c
where c.person_id = (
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
where i.person_id = (
  select dp.person_id
  from people.db_principal dp
  where dp.role_name = current_user::name
    and dp.enabled
)
order by i.kind;
