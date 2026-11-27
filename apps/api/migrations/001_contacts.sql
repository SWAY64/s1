-- Contacts module. Everyone is a contact; badges say what they are.
-- Only the s1_contacts login can read or write this schema.

create schema if not exists contacts authorization s1_owner;
revoke all on schema contacts from public;
grant usage on schema contacts to s1_contacts;

create table contacts.contact (
  id              uuid primary key default gen_random_uuid(),
  owner_id        uuid not null,
  first_name      text not null,
  last_name       text not null default '',
  mobile          text,
  email           text,
  business        text,
  category        text,
  location        text,
  -- Spam Act: permission to send marketing emails, and how we got it.
  email_consent   boolean not null default false,
  consent_at      timestamptz,
  consent_source  text,
  notes           text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  check (not email_consent or consent_at is not null)
);
create index contact_owner on contacts.contact (owner_id);
create index contact_name on contacts.contact (lower(last_name), lower(first_name));

create table contacts.badge (
  contact_id  uuid not null references contacts.contact(id) on delete cascade,
  badge       text not null check (badge in ('Lead','Deal','Client','Referrer','Service','Network')),
  primary key (contact_id, badge)
);

-- Referral fee terms for referrers. No bank details are stored, ever:
-- Sam pays from his banking app; S1 records amounts and paid dates only.
create table contacts.referral_terms (
  contact_id  uuid primary key references contacts.contact(id) on delete cascade,
  fee_type    text not null check (fee_type in ('pct','flat','none','tbc')),
  rate_pct    numeric(6,3),
  amount      numeric(12,2),
  paid_when   text,
  gst         boolean not null default false,
  agreement   boolean not null default false,
  notes       text,
  check (fee_type <> 'pct' or rate_pct is not null),
  check (fee_type <> 'flat' or amount is not null)
);

-- Labelled links between contacts: Referred by, Co-applicant, Accountant...
create table contacts.relationship (
  id          uuid primary key default gen_random_uuid(),
  from_id     uuid not null references contacts.contact(id) on delete cascade,
  to_id       uuid not null references contacts.contact(id) on delete cascade,
  label       text not null,
  created_at  timestamptz not null default now(),
  unique (from_id, to_id, label)
);

grant select, insert, update, delete on all tables in schema contacts to s1_contacts;

-- Row-level security: you only ever see rows you own.
alter table contacts.contact enable row level security;
alter table contacts.contact force row level security;
create policy own_rows on contacts.contact
  using (owner_id = core.current_user_id())
  with check (owner_id = core.current_user_id());

alter table contacts.badge enable row level security;
alter table contacts.badge force row level security;
create policy own_rows on contacts.badge
  using (exists (select 1 from contacts.contact c where c.id = contact_id and c.owner_id = core.current_user_id()));

alter table contacts.referral_terms enable row level security;
alter table contacts.referral_terms force row level security;
create policy own_rows on contacts.referral_terms
  using (exists (select 1 from contacts.contact c where c.id = contact_id and c.owner_id = core.current_user_id()));

alter table contacts.relationship enable row level security;
alter table contacts.relationship force row level security;
create policy own_rows on contacts.relationship
  using (exists (select 1 from contacts.contact c where c.id = from_id and c.owner_id = core.current_user_id()));
