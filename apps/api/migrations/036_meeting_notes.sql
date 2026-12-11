-- Meeting becomes a note type (Dec 2026), beside Note, Call, SMS and Email. (The Meetings tab, which waited on a
-- calendar connection, is gone.)
do $$ declare t text; c text; begin
  foreach t in array array['pipeline.note', 'contacts.note'] loop
    for c in select conname from pg_constraint where conrelid = t::regclass and contype = 'c' and pg_get_constraintdef(oid) ilike '%type%' loop
      execute format('alter table %s drop constraint %I', t, c);
    end loop;
    execute format('alter table %s add constraint note_type_check check (type in (''note'', ''call'', ''meeting'', ''sms'', ''email''))', t);
  end loop;
end $$;
