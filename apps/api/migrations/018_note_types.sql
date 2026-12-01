-- Notes get a type (a plain note, a call, an SMS or an email) and can be rich
-- text: formatting is kept, cleaned on every save (see core/sanitize.ts).
-- Rich text is longer than the words in it, so the limit goes up to 20,000.
alter table pipeline.note add column type text not null default 'note' check (type in ('note', 'call', 'sms', 'email'));
alter table contacts.note add column type text not null default 'note' check (type in ('note', 'call', 'sms', 'email'));

alter table pipeline.note drop constraint if exists note_body_check;
alter table pipeline.note add constraint note_body_check check (length(body) between 1 and 20000);
alter table contacts.note drop constraint if exists note_body_check;
alter table contacts.note add constraint note_body_check check (length(body) between 1 and 20000);

grant update (type) on pipeline.note to s1_pipeline;
grant update (type) on contacts.note to s1_contacts;
