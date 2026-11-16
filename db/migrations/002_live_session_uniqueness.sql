-- 002_live_session_uniqueness.sql
-- Tighten the invariant enforced by Store.createSession: an account may have at
-- most one live session, where "live" means either active or recoverable
-- (expired). Older databases may contain more than one expired row per account,
-- so collapse those to history before creating the unique index.

with ranked as (
  select id,
         row_number() over (
           partition by account_id
           order by (status = 'active') desc, created_at desc, id desc
         ) as position
    from nova.sessions
   where status in ('active', 'expired')
)
update nova.sessions s
   set status = 'superseded',
       lease_owner = null,
       lease_until = null,
       next_check_at = null,
       backoff_until = null,
       updated_at = now()
  from ranked r
 where s.id = r.id
   and r.position > 1;

drop index if exists nova.sessions_one_active_per_account;

create unique index if not exists sessions_one_live_per_account
  on nova.sessions (account_id)
  where status in ('active', 'expired');

comment on index nova.sessions_one_live_per_account is
  'At most one active/expired (recoverable) session per account; history is retained separately.';
