-- The modules may write a note's draft (026). Note columns are granted one by one, like body and type.
grant update (draft) on pipeline.note to s1_pipeline;
grant update (draft) on contacts.note to s1_contacts;
