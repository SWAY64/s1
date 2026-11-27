-- Fields that Sam's WORKFLOW sheet has and S1 didn't, added so the sheet can
-- be imported without losing anything. No financial or identity data here.

-- Contacts: where they are, what they do, and the referrer's own status.
alter table contacts.contact
  add column phone        text,
  add column suburb       text,
  add column state        text,
  add column industry     text,
  add column status       text,
  add column in_effi      boolean not null default false,
  -- Which import added this row (empty for rows added by hand).
  add column import_batch uuid;
create index contact_email on contacts.contact (owner_id, lower(email)) where email is not null;
create index contact_import_batch on contacts.contact (import_batch) where import_batch is not null;

-- Pipeline: the dates and ids a loan picks up as it moves along.
alter table pipeline.record
  add column lodged_on    date,
  add column settled_on   date,
  add column loan_id      text,
  add column broker       text,
  add column import_batch uuid;
create index record_import_batch on pipeline.record (import_batch) where import_batch is not null;
