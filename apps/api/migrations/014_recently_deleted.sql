-- Recently deleted. Deleting a contact or an opportunity marks it deleted
-- instead of removing it; it can be restored for 30 days, then it's removed
-- for good. Row-level security hides deleted rows everywhere (and anything
-- hanging off them, whose rules look the rows up), except in the Recently
-- deleted screen, which turns on app.bin for its own transaction.
alter table contacts.contact add column deleted_at timestamptz;
alter table pipeline.record  add column deleted_at timestamptz;
create index contact_deleted on contacts.contact (deleted_at) where deleted_at is not null;
create index record_deleted  on pipeline.record  (deleted_at) where deleted_at is not null;

create function core.show_bin() returns boolean
language sql stable as $$
  select coalesce(current_setting('app.bin', true), '') = 'on'
$$;
grant execute on function core.show_bin() to s1_core, s1_contacts, s1_pipeline;

drop policy own_rows on contacts.contact;
create policy own_rows on contacts.contact
  using (owner_id = core.current_user_id() and (deleted_at is null or core.show_bin()))
  with check (owner_id = core.current_user_id());

drop policy own_rows on pipeline.record;
create policy own_rows on pipeline.record
  using (owner_id = core.current_user_id() and (deleted_at is null or core.show_bin()))
  with check (owner_id = core.current_user_id());
