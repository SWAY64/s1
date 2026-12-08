-- Notes can hold tables now (pasted from Excel, Sheets, Word …), with each cell's colours and sizes, which takes
-- more room than plain text: a note may be up to 100,000 characters (was 20,000). Only the limit changes.
alter table pipeline.note drop constraint note_body_check;
alter table pipeline.note add constraint note_body_check check (length(body) between 1 and 100000);
alter table contacts.note drop constraint note_body_check;
alter table contacts.note add constraint note_body_check check (length(body) between 1 and 100000);
