-- When a note was last edited (Dec 2026). Notes sort and show by this when set, so an edited note moves to the top
-- with the time of the edit; created_at keeps when it was first written.
alter table contacts.note add column edited_at timestamptz;
alter table pipeline.note add column edited_at timestamptz;
