-- Core: users, the append-only audit log.
-- Runs as s1_owner. Module logins get only what they need.

create extension if not exists pgcrypto;

create schema if not exists core authorization s1_owner;
revoke all on schema core from public;
grant usage on schema core to s1_core, s1_contacts, s1_pipeline;

-- People who can sign in. Beta: Sam only, via Google.
create table core.users (
  id          uuid primary key default gen_random_uuid(),
  email       text not null unique,
  name        text not null,
  role        text not null default 'owner' check (role in ('owner','member')),
  created_at  timestamptz not null default now(),
  disabled_at timestamptz
);
grant select, insert, update on core.users to s1_core;
-- Modules may look up who a user is, nothing more.
grant select (id, name) on core.users to s1_contacts, s1_pipeline;

-- Audit log: who opened, changed or exported what. Append-only.
create table core.audit_log (
  id         bigint generated always as identity primary key,
  at         timestamptz not null default now(),
  user_id    uuid,
  module     text not null,
  action     text not null,
  entity     text,
  entity_id  text,
  detail     jsonb not null default '{}'::jsonb,
  ip         inet
);
create index audit_log_at on core.audit_log (at desc);
create index audit_log_entity on core.audit_log (entity, entity_id);

-- Every module can write audit entries; none can change or delete them.
grant insert on core.audit_log to s1_core, s1_contacts, s1_pipeline;
grant select on core.audit_log to s1_core;

create function core.audit_log_is_append_only() returns trigger
language plpgsql as $$
begin
  raise exception 'audit log is append-only';
end $$;
create trigger audit_log_no_update before update or delete or truncate on core.audit_log
  for each statement execute function core.audit_log_is_append_only();

-- Helper used by row-level security everywhere: the signed-in user for this
-- transaction, set by the API with set_config('app.user_id', ..., true).
create function core.current_user_id() returns uuid
language sql stable as $$
  select nullif(current_setting('app.user_id', true), '')::uuid
$$;
grant execute on function core.current_user_id() to s1_core, s1_contacts, s1_pipeline;
