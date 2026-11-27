-- Workshop module: an open board per client, for working a deal out: text,
-- notes, checklists and calculators, laid out however Sam likes.
-- Only the s1_workshop login can read or write this schema. It refers to
-- pipeline records by id only (no cross-schema foreign keys).

create schema if not exists workshop authorization s1_owner;
revoke all on schema workshop from public;
grant usage on schema workshop to s1_workshop;

-- The shared core: who the signed-in user is, and writing to the audit log.
grant usage on schema core to s1_workshop;
grant execute on function core.current_user_id() to s1_workshop;
grant insert on core.audit_log to s1_workshop;

-- One board per record, stored as a single encrypted block (it holds loan
-- figures). The database never sees what is on a board.
create table workshop.board (
  record_id   uuid primary key,
  owner_id    uuid not null,
  ciphertext  bytea not null,
  iv          bytea not null,
  tag         bytea not null,
  key_id      text  not null,
  wrapped_key bytea,
  rev         integer not null default 1,
  updated_at  timestamptz not null default now()
);
grant select, insert, update, delete on workshop.board to s1_workshop;

alter table workshop.board enable row level security;
alter table workshop.board force row level security;
create policy own_rows on workshop.board
  using (owner_id = core.current_user_id())
  with check (owner_id = core.current_user_id());
