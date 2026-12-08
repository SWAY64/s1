-- Loan Book, step 1: lodgements and loan splits under an opportunity, and the date it was qualified.
-- (Plan: CRM/LOAN-BOOK-PLAN.md.) One opportunity keeps one record; under it:
--  - lodgement: one submission to one lender. Several per opportunity (re-lodge, second lender). Its dates and
--    amounts are permanent milestones: the Loan Book is built from them and never loses a row.
--  - loan_split: the loan parts in a lodgement, named, with the applicants who borrow on that part. Split dates
--    follow the lodgement's (the API writes the lodgement's date to every split) unless one is changed on its own.
-- Amounts and dates aren't sensitive (the record's value, lender and loan ID are plain columns too).

alter table pipeline.record add column qualified_on date;   -- the day it was first Qualified or a Deal (whichever came first); one date, never cleared

create table pipeline.lodgement (
  id                  uuid primary key default gen_random_uuid(),
  owner_id            uuid not null,
  record_id           uuid not null references pipeline.record(id) on delete cascade,
  seq                 int  not null,                        -- Lodgement 1, 2… on this opportunity
  lender              text,
  status              text not null default 'Lodged'
                      check (status in ('Lodged', 'MIR', 'Pre-Approved', 'Formal Approval', 'Settlement Booked', 'Settled', 'Declined', 'Withdrawn')),
  lodged_for          numeric(14,2),                        -- what was applied for (can be max capacity for a pre-approval)
  pre_approved_amount numeric(14,2),
  lodged_on           date,
  mir_on              date,                                 -- more information requested
  mir_cleared_on      date,
  pre_approved_on     date,
  formal_on           date,
  booked_on           date,                                 -- settlement booked
  settled_on          date,
  declined_on         date,
  withdrawn_on        date,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  deleted_at          timestamptz,                          -- removed by mistake: Undo brings it back
  unique (record_id, seq)
);
create index lodgement_owner on pipeline.lodgement (owner_id, lodged_on);

create table pipeline.loan_split (
  id               uuid primary key default gen_random_uuid(),
  owner_id         uuid not null,
  lodgement_id     uuid not null references pipeline.lodgement(id) on delete cascade,
  sort             int  not null default 0,
  name             text,                                    -- "Chris's investment"
  purpose          text,                                    -- Purchase, Refinance, Cash-out…
  loan_id          text,
  borrowers        uuid[] not null default '{}',            -- contact ids, always applicants on the opportunity
  approved_amount  numeric(14,2),
  settled_amount   numeric(14,2),
  pre_approved_on  date,
  formal_on        date,
  booked_on        date,
  settled_on       date,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index loan_split_lodgement on pipeline.loan_split (lodgement_id, sort);
create index loan_split_owner on pipeline.loan_split (owner_id, settled_on);

grant select, insert, update, delete on pipeline.lodgement, pipeline.loan_split to s1_pipeline;

-- Same rule as the opportunity: your own rows only. A lodgement on a deleted opportunity is hidden with it
-- (the record lookup is filtered by the record's own rule); a removed lodgement only shows in the bin view.
alter table pipeline.lodgement enable row level security;
alter table pipeline.lodgement force row level security;
create policy own_rows on pipeline.lodgement
  using (owner_id = core.current_user_id() and (deleted_at is null or core.show_bin())
         and exists (select 1 from pipeline.record r where r.id = record_id))
  with check (owner_id = core.current_user_id());

alter table pipeline.loan_split enable row level security;
alter table pipeline.loan_split force row level security;
create policy own_rows on pipeline.loan_split
  using (owner_id = core.current_user_id() and exists (select 1 from pipeline.lodgement l where l.id = lodgement_id))
  with check (owner_id = core.current_user_id());

-- ---- Fill from what S1 already knows, once, so the Loan Book is complete from day one. ----
-- Row-level security is lifted for this step only (the migration isn't any one user), then put back.
alter table pipeline.record no force row level security;        alter table pipeline.record disable row level security;
alter table pipeline.status_change no force row level security; alter table pipeline.status_change disable row level security;
alter table pipeline.co_applicant no force row level security;  alter table pipeline.co_applicant disable row level security;
alter table pipeline.lodgement no force row level security;     alter table pipeline.lodgement disable row level security;
alter table pipeline.loan_split no force row level security;    alter table pipeline.loan_split disable row level security;

-- Qualified: the first time it was set to "Qualified" or moved out of Leads, whichever came first; failing a log of
-- either (imported straight into a later stage), the day received. Counts leads on "Qualified" now or before.
-- One date per opportunity, so a lead that was Qualified and then became a Deal is still one qualified lead.
update pipeline.record r set qualified_on = coalesce(
  (select min(s.at)::date from pipeline.status_change s where s.record_id = r.id and (s.to_grp <> 'Lead' or s.to_status = 'Qualified')),
  r.received_on)
where r.grp <> 'Lead' or r.status = 'Qualified'
   or exists (select 1 from pipeline.status_change s where s.record_id = r.id and s.to_status = 'Qualified');

-- Lodgement 1, with one split, for every opportunity that reached Lodgements. Dates come from the record, or else
-- from the first time it reached that status.
create temp table s1_first on commit drop as
  select record_id, to_status, min(at)::date as on_day from pipeline.status_change group by record_id, to_status;
create temp table s1_lodged_grp on commit drop as
  select record_id, min(at)::date as on_day from pipeline.status_change where to_grp = 'Lodged' group by record_id;

insert into pipeline.lodgement (owner_id, record_id, seq, lender, status, lodged_for, lodged_on, pre_approved_on, formal_on, booked_on, settled_on)
select r.owner_id, r.id, 1, r.lender,
       case when r.grp = 'Lodged' and r.status in ('Lodged', 'Pre-Approved', 'Formal Approval') then r.status
            when r.grp = 'Lodged' then 'Lodged'
            when r.grp = 'Settled' and r.status = 'Settlement Booked' then 'Settlement Booked'
            else 'Settled' end,
       r.value,
       coalesce(r.lodged_on, (select on_day from s1_lodged_grp g where g.record_id = r.id)),
       (select on_day from s1_first f where f.record_id = r.id and f.to_status = 'Pre-Approved'),
       (select on_day from s1_first f where f.record_id = r.id and f.to_status = 'Formal Approval'),
       (select on_day from s1_first f where f.record_id = r.id and f.to_status = 'Settlement Booked'),
       coalesce(r.settled_on, (select on_day from s1_first f where f.record_id = r.id and f.to_status = 'Settled'))
from pipeline.record r
where r.grp in ('Lodged', 'Settled', 'Client', 'Discharged');

insert into pipeline.loan_split (owner_id, lodgement_id, sort, name, purpose, loan_id, borrowers, approved_amount, settled_amount,
                                 pre_approved_on, formal_on, booked_on, settled_on)
select l.owner_id, l.id, 0, 'Loan 1', r.purpose, r.loan_id,
       array[r.contact_id] || coalesce((select array_agg(a.contact_id order by a.added_at) from pipeline.co_applicant a where a.record_id = r.id and a.contact_id <> r.contact_id), '{}'),
       case when l.formal_on is not null or l.status in ('Formal Approval', 'Settlement Booked', 'Settled') then r.value end,
       case when l.status = 'Settled' then r.value end,
       l.pre_approved_on, l.formal_on, l.booked_on, l.settled_on
from pipeline.lodgement l join pipeline.record r on r.id = l.record_id;

alter table pipeline.record enable row level security;        alter table pipeline.record force row level security;
alter table pipeline.status_change enable row level security; alter table pipeline.status_change force row level security;
alter table pipeline.co_applicant enable row level security;  alter table pipeline.co_applicant force row level security;
alter table pipeline.lodgement enable row level security;     alter table pipeline.lodgement force row level security;
alter table pipeline.loan_split enable row level security;    alter table pipeline.loan_split force row level security;
