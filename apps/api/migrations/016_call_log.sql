-- Each "Log call attempt", dated, so calls show in the activity timeline.
create table pipeline.call_log (
  id          uuid primary key default gen_random_uuid(),
  record_id   uuid not null references pipeline.record(id) on delete cascade,
  at          timestamptz not null default now(),
  by_user     uuid not null
);
create index call_log_record on pipeline.call_log (record_id, at desc);
grant select, insert, delete on pipeline.call_log to s1_pipeline;

alter table pipeline.call_log enable row level security;
alter table pipeline.call_log force row level security;
create policy own_rows on pipeline.call_log
  using (exists (select 1 from pipeline.record r where r.id = record_id and r.owner_id = core.current_user_id()))
  with check (exists (select 1 from pipeline.record r where r.id = record_id and r.owner_id = core.current_user_id()));
