-- Pipeline module: one record per client opportunity, moving through groups.
-- Only the s1_pipeline login can read or write this schema. It refers to
-- contacts by id only (no cross-schema foreign keys), so the modules stay apart.

create schema if not exists pipeline authorization s1_owner;
revoke all on schema pipeline from public;
grant usage on schema pipeline to s1_pipeline;

-- Groups and statuses are settings, not code: renaming or adding one is a row change.
create table pipeline.grp (
  key    text primary key,
  label  text not null,
  sort   int  not null
);
create table pipeline.status (
  grp     text not null references pipeline.grp(key) on update cascade,
  name    text not null,
  colour  text not null,
  sort    int  not null,
  primary key (grp, name)
);

insert into pipeline.grp (key, label, sort) values
  ('Lead','Leads',1),('Deal','Deals',2),('Lodged','Lodgements',3),
  ('Settled','Settlements',4),('Client','Active Clients',5),('Discharged','Discharged',6);

insert into pipeline.status (grp, name, colour, sort) values
  ('Lead','NEW!','#A51F1A',1),('Lead','TBC','#5B2E86',2),('Lead','Follow Up','#FBE5A3',3),
  ('Lead','Attempting','#8E8E8E',4),('Lead','Connected','#D9EDC9',5),('Lead','Docs Requested','#C7E1F4',6),
  ('Lead','On Hold','#F0884E',7),('Lead','Future Opportunity','#C9B6E4',8),('Lead','Nurture','#5A7BA6',9),
  ('Lead','Non-Responsive','#E35A57',10),('Lead','Disqualified','#A51F1A',11),('Lead','Qualified','#2F6E46',12),
  ('Deal','Docs Missing','#2456A8',1),('Deal','Docs Received','#2F6E46',2),('Deal','Options Presented','#F6CFCB',3),
  ('Deal','Strategy Accepted','#F5C9AE',4),('Deal','Preparing Lodgement','#FBE5A3',5),('Deal','On Hold','#F0884E',6),
  ('Deal','Future Opp','#5B2E86',7),('Deal','Non-Responsive','#E35A57',8),('Deal','Disqualified','#A51F1A',9),
  ('Lodged','Lodged','#E3D4F2',1),('Lodged','Pre-Approved','#C7E1F4',2),('Lodged','Formal Approval','#D9EDC9',3),
  ('Settled','Settlement Booked','#C7E1F4',1),('Settled','Settled','#2F6E46',2),
  ('Client','Up to Date','#D9EDC9',1),('Client','Annual Review Due','#FBE5A3',2),('Client','Rate Review','#C7E1F4',3),
  ('Client','Refi / Top-Up Opportunity','#F5C9AE',4),
  ('Discharged','Refinanced Away','#E35A57',1),('Discharged','Property Sold','#B3B3B3',2),('Discharged','Loan Paid Off','#2F6E46',3);

create table pipeline.record (
  id                   uuid primary key default gen_random_uuid(),
  owner_id             uuid not null,
  contact_id           uuid not null,
  grp                  text not null,
  status               text not null,
  bucket               text check (bucket in ('Fast-Track','Pre-Approval','Early Stages')),
  value                numeric(14,2),
  purpose              text,
  source               text,
  referrer_contact_id  uuid,
  referral_fee         numeric(12,2),
  referral_fee_paid_on date,
  credit_analyst       text,
  loan_processor       text,
  lender               text,
  received_on          date not null default current_date,
  call_attempts        int  not null default 0 check (call_attempts >= 0),
  docs_returned_days   int,
  next_step            text,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  foreign key (grp, status) references pipeline.status(grp, name) on update cascade
);
create index record_owner_grp on pipeline.record (owner_id, grp, status);
create index record_contact on pipeline.record (contact_id);

-- Every status change is dated: this is what Reports are built from.
create table pipeline.status_change (
  id           bigint generated always as identity primary key,
  record_id    uuid not null references pipeline.record(id) on delete cascade,
  from_grp     text,
  from_status  text,
  to_grp       text not null,
  to_status    text not null,
  at           timestamptz not null default now(),
  by_user      uuid
);
create index status_change_record on pipeline.status_change (record_id, at);

-- Initial Call notes: one encrypted block per record (AES-256-GCM, done in
-- the API with a key from AWS KMS in production). The database never sees plain text.
create table pipeline.call_notes (
  record_id   uuid primary key references pipeline.record(id) on delete cascade,
  ciphertext  bytea not null,
  iv          bytea not null,
  tag         bytea not null,
  key_id      text  not null,
  updated_at  timestamptz not null default now()
);

grant select on pipeline.grp, pipeline.status to s1_pipeline;
grant select, insert, update, delete on pipeline.record, pipeline.call_notes to s1_pipeline;
grant select, insert on pipeline.status_change to s1_pipeline;

alter table pipeline.record enable row level security;
alter table pipeline.record force row level security;
create policy own_rows on pipeline.record
  using (owner_id = core.current_user_id())
  with check (owner_id = core.current_user_id());

alter table pipeline.status_change enable row level security;
alter table pipeline.status_change force row level security;
create policy own_rows on pipeline.status_change
  using (exists (select 1 from pipeline.record r where r.id = record_id and r.owner_id = core.current_user_id()))
  with check (exists (select 1 from pipeline.record r where r.id = record_id and r.owner_id = core.current_user_id()));

alter table pipeline.call_notes enable row level security;
alter table pipeline.call_notes force row level security;
create policy own_rows on pipeline.call_notes
  using (exists (select 1 from pipeline.record r where r.id = record_id and r.owner_id = core.current_user_id()))
  with check (exists (select 1 from pipeline.record r where r.id = record_id and r.owner_id = core.current_user_id()));
