-- Fact Find (was Initial Call notes) and Workshop boards belong to the person,
-- not to one opportunity: one of each per contact, carried across every loan.
-- Notes saved the old way (per opportunity) are moved across the first time
-- the person's Fact Find or Workshop is opened, then removed from the old place.

-- One encrypted block per person. The database never sees plain text.
create table contacts.fact_find (
  contact_id  uuid primary key references contacts.contact(id) on delete cascade,
  ciphertext  bytea not null,
  iv          bytea not null,
  tag         bytea not null,
  key_id      text  not null,
  wrapped_key bytea,
  rev         integer not null default 1,
  updated_at  timestamptz not null default now()
);
grant select, insert, update, delete on contacts.fact_find to s1_contacts;

alter table contacts.fact_find enable row level security;
alter table contacts.fact_find force row level security;
create policy own_rows on contacts.fact_find
  using (exists (select 1 from contacts.contact c where c.id = contact_id and c.owner_id = core.current_user_id()))
  with check (exists (select 1 from contacts.contact c where c.id = contact_id and c.owner_id = core.current_user_id()));

-- One Workshop board per person. Like the old boards, it refers to the contact
-- by id only (no cross-schema foreign key); Contacts says whose it is.
create table workshop.contact_board (
  contact_id  uuid primary key,
  owner_id    uuid not null,
  ciphertext  bytea not null,
  iv          bytea not null,
  tag         bytea not null,
  key_id      text  not null,
  wrapped_key bytea,
  rev         integer not null default 1,
  updated_at  timestamptz not null default now()
);
grant select, insert, update, delete on workshop.contact_board to s1_workshop;

alter table workshop.contact_board enable row level security;
alter table workshop.contact_board force row level security;
create policy own_rows on workshop.contact_board
  using (owner_id = core.current_user_id())
  with check (owner_id = core.current_user_id());
