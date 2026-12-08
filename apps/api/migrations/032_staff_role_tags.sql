-- Credit Analyst and Loan Processor names came in from sheets with a role marker ("Sarina Das (CA)", "(LP)").
-- Take the marker out once; the card and imports drop it from now on. Contacts are not touched.
-- Row-level security is lifted for this step only (the migration isn't any one user), then put back.
alter table pipeline.record no force row level security;   alter table pipeline.record disable row level security;

update pipeline.record set
  credit_analyst = nullif(btrim(regexp_replace(regexp_replace(credit_analyst, '\s*\((CA|LP)\)\s*', ' ', 'gi'), '\s+', ' ', 'g')), ''),
  loan_processor = nullif(btrim(regexp_replace(regexp_replace(loan_processor, '\s*\((CA|LP)\)\s*', ' ', 'gi'), '\s+', ' ', 'g')), '')
where credit_analyst ~* '\((CA|LP)\)' or loan_processor ~* '\((CA|LP)\)';

alter table pipeline.record enable row level security;     alter table pipeline.record force row level security;
