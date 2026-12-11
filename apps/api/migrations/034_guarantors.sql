-- Guarantors on an opportunity, kept like co-applicants: a person's part in the application, not a
-- relationship. Connections shows them (amber) to everyone on the same file; the Fact Find's Guarantors
-- section adds and removes them here.
create table pipeline.guarantor (
  record_id   uuid not null references pipeline.record(id) on delete cascade,
  contact_id  uuid not null,
  added_at    timestamptz not null default now(),
  primary key (record_id, contact_id)
);
create index guarantor_contact on pipeline.guarantor (contact_id);
grant select, insert, update, delete on pipeline.guarantor to s1_pipeline;

alter table pipeline.guarantor enable row level security;
alter table pipeline.guarantor force row level security;
create policy own_rows on pipeline.guarantor
  using (exists (select 1 from pipeline.record r where r.id = record_id and r.owner_id = core.current_user_id()))
  with check (exists (select 1 from pipeline.record r where r.id = record_id and r.owner_id = core.current_user_id()));
