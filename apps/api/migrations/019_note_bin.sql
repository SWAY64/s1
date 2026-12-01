-- Deleting a note sends it to Recently deleted for 30 days (like contacts and
-- opportunities) instead of removing it. Row-level security hides deleted
-- notes everywhere except the Recently deleted screen (app.bin on).
alter table pipeline.note add column deleted_at timestamptz;
alter table contacts.note add column deleted_at timestamptz;
create index note_deleted on pipeline.note (deleted_at) where deleted_at is not null;
create index cnote_deleted on contacts.note (deleted_at) where deleted_at is not null;

grant update (deleted_at) on pipeline.note to s1_pipeline;
grant update (deleted_at) on contacts.note to s1_contacts;

drop policy own_rows on pipeline.note;
create policy own_rows on pipeline.note
  using ((deleted_at is null or core.show_bin()) and exists (select 1 from pipeline.record r where r.id = record_id and r.owner_id = core.current_user_id()))
  with check (exists (select 1 from pipeline.record r where r.id = record_id and r.owner_id = core.current_user_id()));

drop policy own_rows on contacts.note;
create policy own_rows on contacts.note
  using ((deleted_at is null or core.show_bin()) and exists (select 1 from contacts.contact c where c.id = contact_id and c.owner_id = core.current_user_id()))
  with check (exists (select 1 from contacts.contact c where c.id = contact_id and c.owner_id = core.current_user_id()));
