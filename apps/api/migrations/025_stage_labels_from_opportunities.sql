-- A person's Lead / Deal / Client label now comes from the opportunities they're on (as the primary applicant or a
-- co-applicant): the furthest stage of any that isn't deleted, or no label on none. The app keeps it in step from
-- now on; this puts everyone right once. (Labels had been set once and never updated: a deleted lead left "Lead",
-- a lead moved to Settled stayed "Lead", and new contacts made from a Fact Find copied the other person's label.)

-- Row-level security is lifted for this step only (the migration isn't any one user), then put back.
alter table contacts.badge no force row level security;     alter table contacts.badge disable row level security;
alter table contacts.contact no force row level security;   alter table contacts.contact disable row level security;
alter table pipeline.record no force row level security;    alter table pipeline.record disable row level security;
alter table pipeline.co_applicant no force row level security; alter table pipeline.co_applicant disable row level security;

create temp table s1_stage on commit drop as
with on_rec as (
  select r.contact_id as id, r.grp from pipeline.record r where r.deleted_at is null
  union all
  select a.contact_id, r.grp from pipeline.co_applicant a join pipeline.record r on r.id = a.record_id where r.deleted_at is null
)
select id, case max(case grp when 'Lead' then 1 when 'Settled' then 3 when 'Client' then 3 when 'Discharged' then 3 else 2 end)
  when 1 then 'Lead' when 2 then 'Deal' else 'Client' end as badge
from on_rec group by id;

delete from contacts.badge b where b.badge in ('Lead', 'Deal', 'Client')
  and not exists (select 1 from s1_stage s where s.id = b.contact_id and s.badge = b.badge);
insert into contacts.badge (contact_id, badge)
  select s.id, s.badge from s1_stage s join contacts.contact c on c.id = s.id
  on conflict do nothing;

alter table contacts.badge enable row level security;        alter table contacts.badge force row level security;
alter table contacts.contact enable row level security;      alter table contacts.contact force row level security;
alter table pipeline.record enable row level security;       alter table pipeline.record force row level security;
alter table pipeline.co_applicant enable row level security; alter table pipeline.co_applicant force row level security;
