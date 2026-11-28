-- Pipeline column layouts: the order and width of the list's columns, kept per
-- stage (one for all Leads, one for all Deals, ... and one for All Stages), so
-- they follow Sam to any device. Holds only column names and pixel widths.
create table pipeline.layout (
  owner_id   uuid not null,
  key        text not null,
  layout     jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (owner_id, key)
);
grant select, insert, update, delete on pipeline.layout to s1_pipeline;

alter table pipeline.layout enable row level security;
alter table pipeline.layout force row level security;
create policy own_rows on pipeline.layout
  using (owner_id = core.current_user_id())
  with check (owner_id = core.current_user_id());
