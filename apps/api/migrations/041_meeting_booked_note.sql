-- A Meeting Booked note (Dec 2026): what the Meeting pop-up saves once you say the invite went out. Its own type
-- so its header reads "Meeting Booked"; listed under Meetings with the other meeting notes.
do $$ declare t text; c text; begin
  foreach t in array array['pipeline.note', 'contacts.note'] loop
    for c in select conname from pg_constraint where conrelid = t::regclass and contype = 'c' and pg_get_constraintdef(oid) ilike '%type%' loop
      execute format('alter table %s drop constraint %I', t, c);
    end loop;
    execute format('alter table %s add constraint note_type_check check (type in (''note'', ''call'', ''meeting'', ''booked'', ''sms'', ''email''))', t);
  end loop;
end $$;
