-- bootstrap.sql
-- Run once as a PostgreSQL superuser, before the first migration.
--
--   psql -v ON_ERROR_STOP=1 \
--     -v db_name=nova_mcp \
--     -v migrator_password='...' \
--     -v gateway_password='...' \
--     -v readonly_password='...' \
--     -f db/bootstrap.sql
--
-- This file creates cluster-level roles and the database. It is idempotent:
-- re-running it resets the three login passwords and re-applies memberships.
-- It deliberately does not create tables; migrations own the schema.
--
-- Do not run this as nova_migrator. Creating a database and roles requires a
-- cluster administrator.

\set ON_ERROR_STOP on

\if :{?db_name}
\else
  \warn 'bootstrap: missing -v db_name=...'
  \quit 1
\endif
\if :{?migrator_password}
\else
  \warn 'bootstrap: missing -v migrator_password=...'
  \quit 1
\endif
\if :{?gateway_password}
\else
  \warn 'bootstrap: missing -v gateway_password=...'
  \quit 1
\endif
\if :{?readonly_password}
\else
  \warn 'bootstrap: missing -v readonly_password=...'
  \quit 1
\endif

-- Opaque per-person child roles are created later by people.ensure_principal.
-- The broad group role is NOLOGIN and cannot own objects or connect.
select format(
  'create role app_user nologin nosuperuser nocreatedb nocreaterole noinherit noreplication nobypassrls'
)
where not exists (select 1 from pg_catalog.pg_roles where rolname = 'app_user')
\gexec

-- Owns the people self views and the two SECURITY DEFINER functions that keep
-- the projection current. It cannot log in and has no role-creation rights.
select format(
  'create role people_view_owner nologin nosuperuser nocreatedb nocreaterole noinherit noreplication nobypassrls'
)
where not exists (select 1 from pg_catalog.pg_roles where rolname = 'people_view_owner')
\gexec

-- Owns people.ensure_principal. CREATEROLE is the only privileged attribute;
-- it cannot bypass row security, create databases, or act as superuser.
select format(
  'create role people_provisioner nologin nosuperuser nocreatedb createrole noinherit noreplication nobypassrls'
)
where not exists (select 1 from pg_catalog.pg_roles where rolname = 'people_provisioner')
\gexec

-- Migration/DDL role. It owns the database and schemas and is used only by the
-- one-shot migration job, never by the running application.
select format(
  'create role nova_migrator login password %L nosuperuser nocreatedb nocreaterole noinherit noreplication nobypassrls',
  :'migrator_password'
)
where not exists (select 1 from pg_catalog.pg_roles where rolname = 'nova_migrator')
\gexec

select format(
  'alter role nova_migrator with login password %L nosuperuser nocreatedb nocreaterole noinherit noreplication nobypassrls',
  :'migrator_password'
)
\gexec

-- Runtime role. It may SET ROLE to one child at a time (NOINHERIT) but is not
-- a member of app_user itself, so an unselected connection sees no people data.
select format(
  'create role nova_gateway login password %L nosuperuser nocreatedb nocreaterole noinherit noreplication nobypassrls',
  :'gateway_password'
)
where not exists (select 1 from pg_catalog.pg_roles where rolname = 'nova_gateway')
\gexec

select format(
  'alter role nova_gateway with login password %L nosuperuser nocreatedb nocreaterole noinherit noreplication nobypassrls',
  :'gateway_password'
)
\gexec

-- Human break-glass read-only account. It is separate from the application and
-- receives only the curated read-only views created by db/grants.sql.
select format(
  'create role nova_readonly login password %L nosuperuser nocreatedb nocreaterole noinherit noreplication nobypassrls',
  :'readonly_password'
)
where not exists (select 1 from pg_catalog.pg_roles where rolname = 'nova_readonly')
\gexec

select format(
  'alter role nova_readonly with login password %L nosuperuser nocreatedb nocreaterole noinherit noreplication nobypassrls',
  :'readonly_password'
)
\gexec

-- Only the provisioner may grant the group role to new child roles.
grant app_user to people_provisioner with admin option;

select format('create database %I owner nova_migrator', :'db_name')
where not exists (select 1 from pg_catalog.pg_database where datname = :'db_name')
\gexec

select format('alter database %I owner to nova_migrator', :'db_name')
\gexec
select format('revoke all on database %I from public', :'db_name')
\gexec
select format(
  'grant connect on database %I to nova_migrator, nova_gateway, nova_readonly',
  :'db_name'
)
\gexec

\connect :db_name

create schema if not exists nova authorization nova_migrator;
create schema if not exists people authorization nova_migrator;

revoke all on schema nova from public;
revoke all on schema people from public;
revoke create on schema public from public;

grant usage on schema nova to nova_gateway, nova_readonly;
grant usage on schema people to nova_gateway, people_provisioner, people_view_owner, app_user;

-- Required only so ALTER VIEW/FUNCTION ... OWNER TO people_view_owner can
-- succeed. The role is NOLOGIN and is never used for ordinary sessions.
grant create on schema people to people_view_owner;

-- Functions default to EXECUTE for PUBLIC. Remove that default explicitly for
-- both schemas; db/grants.sql also revokes it from already-created functions.
alter default privileges for role nova_migrator in schema nova
  revoke execute on functions from public;
alter default privileges for role nova_migrator in schema nova
  revoke all on tables from public;
alter default privileges for role nova_migrator in schema nova
  revoke all on sequences from public;
alter default privileges for role nova_migrator in schema people
  revoke execute on functions from public;
alter default privileges for role nova_migrator in schema people
  revoke all on tables from public;
alter default privileges for role nova_migrator in schema people
  revoke all on sequences from public;

\echo 'bootstrap complete'
