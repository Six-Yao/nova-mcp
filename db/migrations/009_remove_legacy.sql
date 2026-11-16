-- 009_remove_legacy.sql
-- Remove the v0.1/v0.2 compatibility model:
--   static connection tokens, the local/legacy pseudo-users, and their columns.
--
-- Authentication is now OAuth or a browser-bound Agent session. Nothing reads
-- nova.connections or users.kind/users.slug, so the data and the schema go away
-- together instead of being kept as a permanent compatibility layer.

-- Events only used connection_id while static tokens were the Agent identity.
alter table nova.events drop constraint if exists events_connection_id_fkey;
drop index if exists nova.events_connection_occurred_idx;
alter table nova.events drop column if exists connection_id;

-- Static bearer tokens are no longer accepted. Dropping the table also removes
-- token hashes, so a previously issued nova_conn_ token can never be revived.
drop table if exists nova.connections cascade;

-- The local/legacy pseudo-users existed only to own migrated v0.1 data and the
-- stdio bootstrap. Their sessions and grants cascade with them.
delete from nova.users where kind in ('local', 'legacy');

alter table nova.users drop constraint if exists users_kind_check;
alter table nova.users drop constraint if exists users_slug_not_blank;
drop index if exists nova.users_slug_key;
alter table nova.users drop column if exists slug;
alter table nova.users drop column if exists kind;

comment on table nova.users is
  'One row per real NJU user. The NJU principal is users.username; identity holds released CAS attributes.';
