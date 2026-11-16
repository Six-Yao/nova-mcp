-- v0.1 nova.events lacked network metadata. CREATE TABLE IF NOT EXISTS in 003
-- preserved the old shape, so add the columns explicitly for existing installs.
alter table nova.events add column if not exists ip_hash text;
alter table nova.events add column if not exists user_agent text;
