-- Pinned notes: a note pinned from its ⋯ menu shows first in the activity (any number, newest note first). null = not pinned.
alter table pipeline.note add column pinned_at timestamptz;
alter table contacts.note add column pinned_at timestamptz;
grant update (pinned_at) on pipeline.note to s1_pipeline;
grant update (pinned_at) on contacts.note to s1_contacts;
