-- Saving an edit sets edited_at (037): the module roles may update that column (their grants are column by column).
grant update (edited_at) on pipeline.note to s1_pipeline;
grant update (edited_at) on contacts.note to s1_contacts;
