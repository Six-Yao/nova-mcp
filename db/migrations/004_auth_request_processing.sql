-- Claim an auth request before contacting CAS. Without this, two concurrent
-- submissions of the same link could both log in and the loser would supersede
-- the winner's fresh session.
alter table nova.auth_requests
  add column if not exists updated_at timestamptz not null default now();

alter table nova.auth_requests
  drop constraint if exists auth_requests_status_check;

alter table nova.auth_requests
  add constraint auth_requests_status_check
  check (status in ('pending', 'processing', 'completed', 'failed', 'expired'));

create index if not exists auth_requests_processing_idx
  on nova.auth_requests (updated_at)
  where status = 'processing';
