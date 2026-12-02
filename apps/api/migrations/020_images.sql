-- Images pasted into a person's notes or onto their Workshop board. Each image
-- is encrypted on its own (like the Fact Find); the database never sees the
-- picture. A note or board refers to an image by its id only. Images go when
-- the person does (and when the note holding them is deleted for good).
create table contacts.image (
  id          uuid primary key default gen_random_uuid(),
  contact_id  uuid not null references contacts.contact(id) on delete cascade,
  mime        text not null check (mime in ('image/png', 'image/jpeg', 'image/webp')),
  bytes       integer not null check (bytes > 0 and bytes <= 3145728),
  ciphertext  bytea not null,
  iv          bytea not null,
  tag         bytea not null,
  key_id      text  not null,
  wrapped_key bytea,
  created_at  timestamptz not null default now()
);
create index image_contact on contacts.image (contact_id);
grant select, insert, update (contact_id), delete on contacts.image to s1_contacts;

alter table contacts.image enable row level security;
alter table contacts.image force row level security;
create policy own_rows on contacts.image
  using (exists (select 1 from contacts.contact c where c.id = contact_id and c.owner_id = core.current_user_id()))
  with check (exists (select 1 from contacts.contact c where c.id = contact_id and c.owner_id = core.current_user_id()));
