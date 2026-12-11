-- The new link words that read the same from both people (Married, Ex-partner, Business partner, Other family)
-- count as one link whichever side it was added from, like De facto and Friend already do. Family words that
-- differ by side (Mother / Son) stay one per side, as designed. Same function as 023 plus those four words.
alter table contacts.relationship no force row level security;
alter table contacts.relationship disable row level security;
drop index contacts.relationship_one_label;

create or replace function contacts.link_key(f uuid, t uuid, l text) returns text
language sql immutable parallel safe as $$
  select case when f < t then f::text || '|' || t::text || '|' || lower(l)
    else t::text || '|' || f::text || '|' || coalesce(case lower(l)
      when 'partner' then 'partner' when 'spouse' then 'spouse' when 'de facto' then 'de facto'
      when 'married' then 'married' when 'ex-partner' then 'ex-partner'
      when 'business partner' then 'business partner' when 'other family' then 'other family'
      when 'primary applicant' then 'co-applicant' when 'co-applicant' then 'primary applicant'
      when 'guarantor' then 'guarantor for' when 'guarantor for' then 'guarantor'
      when 'parent' then 'child' when 'child' then 'parent'
      when 'brother' then 'sibling' when 'sister' then 'sibling' when 'sibling' then 'sibling'
      when 'family' then 'family' when 'friend' then 'friend'
      when 'works at' then 'employee' when 'employee' then 'works at'
      when 'referred by' then 'referral' when 'referral' then 'referred by' when 'other' then 'other'
      end, '~' || lower(l)) end
$$;

-- Where one of those was added from both sides, keep the first one made.
delete from contacts.relationship r using (
  select id, row_number() over (partition by contacts.link_key(from_id, to_id, label) order by created_at, id) as n
  from contacts.relationship) d
where r.id = d.id and d.n > 1;

create unique index relationship_one_label on contacts.relationship (contacts.link_key(from_id, to_id, label));
alter table contacts.relationship enable row level security;
alter table contacts.relationship force row level security;
