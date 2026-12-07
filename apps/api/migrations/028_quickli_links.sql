-- Quickli links on an opportunity: the scenarios worked up in Quickli for this loan. Usually one, sometimes a few.
-- A list of { name, url }; the API allows only https links to Quickli. Kept on the opportunity so every applicant
-- sees the same links.
alter table pipeline.record add column quickli jsonb not null default '[]'::jsonb;
