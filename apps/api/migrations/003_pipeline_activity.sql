-- Client record: activity notes on a record, and the "In EFFI" flag.

alter table pipeline.record add column in_effi boolean not null default false;

-- Short notes in the activity timeline (not the Initial Call notes, which
-- are the encrypted block in pipeline.call_notes).
create table pipeline.note (
  id          uuid primary key default gen_random_uuid(),
  record_id   uuid not null references pipeline.record(id) on delete cascade,
  body        text not null check (length(body) between 1 and 4000),
  created_at  timestamptz not null default now(),
  by_user     uuid not null
);
create index note_record on pipeline.note (record_id, created_at desc);

grant select, insert, delete on pipeline.note to s1_pipeline;

alter table pipeline.note enable row level security;
alter table pipeline.note force row level security;
create policy own_rows on pipeline.note
  using (exists (select 1 from pipeline.record r where r.id = record_id and r.owner_id = core.current_user_id()))
  with check (exists (select 1 from pipeline.record r where r.id = record_id and r.owner_id = core.current_user_id()));
