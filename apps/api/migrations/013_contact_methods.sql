-- Labelled emails and phones. The main mobile, phone and email stay on the
-- contact (with a label each); any extra ones live in contacts.method.
alter table contacts.contact
  add column mobile_label text check (mobile_label in ('Mobile', 'Work', 'Personal', 'Home', 'Other')),
  add column phone_label  text check (phone_label  in ('Mobile', 'Work', 'Personal', 'Home', 'Other')),
  add column email_label  text check (email_label  in ('Work', 'Personal', 'Other'));

create table contacts.method (
  id          uuid primary key default gen_random_uuid(),
  contact_id  uuid not null references contacts.contact(id) on delete cascade,
  kind        text not null check (kind in ('email', 'phone')),
  label       text not null check (label in ('Mobile', 'Work', 'Personal', 'Home', 'Other')),
  value       text not null check (length(value) between 3 and 200),
  created_at  timestamptz not null default now()
);
create index method_contact on contacts.method (contact_id, kind, created_at);
grant select, insert, update, delete on contacts.method to s1_contacts;

alter table contacts.method enable row level security;
alter table contacts.method force row level security;
create policy own_rows on contacts.method
  using (exists (select 1 from contacts.contact c where c.id = contact_id and c.owner_id = core.current_user_id()))
  with check (exists (select 1 from contacts.contact c where c.id = contact_id and c.owner_id = core.current_user_id()));
