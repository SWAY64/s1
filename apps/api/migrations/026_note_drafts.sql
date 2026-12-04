-- An edit to a note is kept as a draft (shown "Draft" on the note) until Save makes it the note. The note's own
-- text stays as it was until then. Cleaned like any note.
alter table contacts.note  add column draft text;
alter table pipeline.note  add column draft text;
