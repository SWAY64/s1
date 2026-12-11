-- Australian mobiles always read 4-3-3 ("0400 111 222"), however they were typed or imported (Sam, 13 Dec).
-- Done here, as each contact is saved, so every way in (contact page, new contact, import, Fact Find, an extra
-- phone) is covered. Only a plain 04 / 05 number of 10 digits is touched; anything else (+61…, a landline,
-- an extension) is kept exactly as typed.
create or replace function contacts.space_mobile(t text) returns text
language sql immutable parallel safe as $$
  select case when t ~ '^[\s\d]+$' and regexp_replace(t, '\s', '', 'g') ~ '^0[45]\d{8}$'
    then regexp_replace(regexp_replace(t, '\s', '', 'g'), '^(\d{4})(\d{3})(\d{3})$', '\1 \2 \3')
    else t end
$$;

create or replace function contacts.space_mobiles() returns trigger
language plpgsql as $$
begin
  if tg_table_name = 'contact' then
    new.mobile := contacts.space_mobile(new.mobile);
    new.phone := contacts.space_mobile(new.phone);
  elsif new.kind = 'phone' then
    new.value := contacts.space_mobile(new.value);
  end if;
  return new;
end
$$;

create trigger contact_space_mobiles before insert or update of mobile, phone on contacts.contact
  for each row execute function contacts.space_mobiles();
create trigger method_space_mobiles before insert or update of value on contacts.method
  for each row execute function contacts.space_mobiles();

-- The ones already saved without spaces.
alter table contacts.contact no force row level security;   alter table contacts.contact disable row level security;
alter table contacts.method no force row level security;    alter table contacts.method disable row level security;
update contacts.contact set mobile = mobile, phone = phone
  where mobile is distinct from contacts.space_mobile(mobile) or phone is distinct from contacts.space_mobile(phone);
update contacts.method set value = value where kind = 'phone' and value is distinct from contacts.space_mobile(value);
alter table contacts.contact enable row level security;     alter table contacts.contact force row level security;
alter table contacts.method enable row level security;      alter table contacts.method force row level security;
