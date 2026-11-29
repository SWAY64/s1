-- Co-applicants on an opportunity. The primary applicant stays on the record
-- (contact_id); anyone else applying with them is listed here. The
-- opportunity shows on every applicant's page.
create table pipeline.co_applicant (
  record_id   uuid not null references pipeline.record(id) on delete cascade,
  contact_id  uuid not null,
  added_at    timestamptz not null default now(),
  primary key (record_id, contact_id)
);
create index co_applicant_contact on pipeline.co_applicant (contact_id);
grant select, insert, update, delete on pipeline.co_applicant to s1_pipeline;

alter table pipeline.co_applicant enable row level security;
alter table pipeline.co_applicant force row level security;
create policy own_rows on pipeline.co_applicant
  using (exists (select 1 from pipeline.record r where r.id = record_id and r.owner_id = core.current_user_id()))
  with check (exists (select 1 from pipeline.record r where r.id = record_id and r.owner_id = core.current_user_id()));
