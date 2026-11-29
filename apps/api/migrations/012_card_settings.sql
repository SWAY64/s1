-- How contact cards are laid out (which properties show, their order, whether
-- empty ones are hidden). One setting applies to every contact's card.
-- Today it's kept per account; when there's a team, this becomes the
-- account default and each person can have their own view on top.
create table contacts.card_settings (
  owner_id   uuid not null,
  key        text not null,
  settings   jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (owner_id, key)
);
grant select, insert, update, delete on contacts.card_settings to s1_contacts;

alter table contacts.card_settings enable row level security;
alter table contacts.card_settings force row level security;
create policy own_rows on contacts.card_settings
  using (owner_id = core.current_user_id())
  with check (owner_id = core.current_user_id());
