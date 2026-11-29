-- Notes on a person, for anyone (referrers, accountants, solicitors…), not
-- only people with a loan. Loan notes stay in pipeline.note.
create table contacts.note (
  id          uuid primary key default gen_random_uuid(),
  contact_id  uuid not null references contacts.contact(id) on delete cascade,
  body        text not null check (length(body) between 1 and 4000),
  created_at  timestamptz not null default now(),
  by_user     uuid not null
);
create index note_contact on contacts.note (contact_id, created_at desc);

grant select, insert, delete on contacts.note to s1_contacts;
grant update (body, contact_id) on contacts.note to s1_contacts;

alter table contacts.note enable row level security;
alter table contacts.note force row level security;
create policy own_rows on contacts.note
  using (exists (select 1 from contacts.contact c where c.id = contact_id and c.owner_id = core.current_user_id()))
  with check (exists (select 1 from contacts.contact c where c.id = contact_id and c.owner_id = core.current_user_id()));
