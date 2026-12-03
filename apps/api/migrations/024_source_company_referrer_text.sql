-- An opportunity's Source can link to a company record (as Referrer links to a contact), and both can instead be
-- plain text that links nothing (and so isn't counted in reports).
--  - source_company_id: the company record the Source is linked to (the source text keeps its name as shown).
--  - referrer_text: who referred them, typed in, when they aren't linked to a contact.
alter table pipeline.record
  add column source_company_id uuid,
  add column referrer_text     text;
create index record_source_company on pipeline.record (source_company_id) where source_company_id is not null;
