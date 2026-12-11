-- Contact Type (Dec 2026): They Are A and Tags become one set of chips.
--  - New badge Personal (friends and family).
--  - Business stays as it is in the data; it's now shown as Industry (property and finance people) and is a chip,
--    not a step on the partner ladder. The ladder is Target → Referrer (shown as Referral Partner: they're paid) → JV.
do $$ declare c text; begin
  for c in select conname from pg_constraint where conrelid = 'contacts.badge'::regclass and contype = 'c' loop
    execute format('alter table contacts.badge drop constraint %I', c);
  end loop;
end $$;
alter table contacts.badge add constraint badge_badge_check
  check (badge in ('Lead','Deal','Client','Personal','Business','Target','Referrer','JV','Service','Network'));
