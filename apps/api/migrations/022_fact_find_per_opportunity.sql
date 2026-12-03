-- The Fact Find belongs to the opportunity: one document per Lead or Deal, the same one whichever
-- applicant it's opened from. A later opportunity for the same people starts as a copy of their
-- latest one, so each deal keeps the Fact Find as it stood at the time.
-- The person's own Fact Find (contacts.fact_find) is left as it was: each opportunity's document is
-- made from it the first time it's opened, and nothing is deleted.

-- One encrypted block per opportunity. The database never sees plain text.
create table pipeline.fact_find (
  record_id   uuid primary key references pipeline.record(id) on delete cascade,
  ciphertext  bytea not null,
  iv          bytea not null,
  tag         bytea not null,
  key_id      text  not null,
  wrapped_key bytea,
  rev         integer not null default 1,
  updated_at  timestamptz not null default now()
);
grant select, insert, update, delete on pipeline.fact_find to s1_pipeline;

alter table pipeline.fact_find enable row level security;
alter table pipeline.fact_find force row level security;
create policy own_rows on pipeline.fact_find
  using (exists (select 1 from pipeline.record r where r.id = record_id and r.owner_id = core.current_user_id()))
  with check (exists (select 1 from pipeline.record r where r.id = record_id and r.owner_id = core.current_user_id()));
