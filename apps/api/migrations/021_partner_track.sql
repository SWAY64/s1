-- The partner track and what a business does.
--  - Badges: Business (a Business Contact), Target (Target Partner), Referrer (shown as Referral Partner)
--    and JV (JV Referral Partner, companies) are one ladder: a contact holds one of them at most.
--  - People: position (Director / Principal, Employee, Contractor). Companies: what they do (business_type),
--    website and city. Industry was already here.
alter table contacts.contact
  add column position      text,
  add column business_type text,
  add column website       text,
  add column city          text;

do $$ declare c text; begin
  for c in select conname from pg_constraint where conrelid = 'contacts.badge'::regclass and contype = 'c' loop
    execute format('alter table contacts.badge drop constraint %I', c);
  end loop;
end $$;
alter table contacts.badge add constraint badge_badge_check
  check (badge in ('Lead','Deal','Client','Business','Target','Referrer','JV','Service','Network'));
