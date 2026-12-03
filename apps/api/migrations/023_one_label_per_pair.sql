-- Links between two contacts never repeat a label. A link reads one way ("Mia is Chris's De facto"), and the
-- same link made from the other side ("Chris is Mia's De facto") is the same thing, as are Co-applicant one way
-- and Primary applicant the other. Different labels between the same two people are fine (Co-applicant and
-- De facto); the same one twice isn't.

-- The link's key: the two people in a fixed order, and the label as read from the first of them (flipped to
-- its other-side word when the link was made from the second, e.g. Parent <-> Child). Two links with the same
-- key are the same link. A label with no other-side word only matches itself made the same way round.
create function contacts.link_key(f uuid, t uuid, l text) returns text
language sql immutable parallel safe as $$
  select case when f < t then f::text || '|' || t::text || '|' || lower(l)
    else t::text || '|' || f::text || '|' || coalesce(case lower(l)
      when 'partner' then 'partner' when 'spouse' then 'spouse' when 'de facto' then 'de facto'
      when 'primary applicant' then 'co-applicant' when 'co-applicant' then 'primary applicant'
      when 'guarantor' then 'guarantor for' when 'guarantor for' then 'guarantor'
      when 'parent' then 'child' when 'child' then 'parent'
      when 'brother' then 'sibling' when 'sister' then 'sibling' when 'sibling' then 'sibling'
      when 'family' then 'family' when 'friend' then 'friend'
      when 'works at' then 'employee' when 'employee' then 'works at'
      when 'referred by' then 'referral' when 'referral' then 'referred by' when 'other' then 'other'
      end, '~' || lower(l)) end
$$;

-- One-off tidy: where the same link was saved more than once, keep the first one made.
-- (Row-level security is lifted for this statement only: the migration isn't any one user.)
alter table contacts.relationship no force row level security;
alter table contacts.relationship disable row level security;
delete from contacts.relationship r using (
  select id, row_number() over (partition by contacts.link_key(from_id, to_id, label) order by created_at, id) as n
  from contacts.relationship) d
where r.id = d.id and d.n > 1;
alter table contacts.relationship enable row level security;
alter table contacts.relationship force row level security;

-- From now on the database refuses a repeat, however it's added.
create unique index relationship_one_label on contacts.relationship (contacts.link_key(from_id, to_id, label));
