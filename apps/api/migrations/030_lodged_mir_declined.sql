-- Loan Book step 3: the Pipeline's Lodgements board gets the two statuses a lodgement can be in that it didn't
-- have: MIR (more information requested) and Declined. Order: Lodged, MIR, Pre-Approved, Formal Approval, Declined.
-- Only adds statuses; no opportunity changes.
insert into pipeline.status (grp, name, colour, sort) values
  ('Lodged', 'MIR', '#FBE5A3', 2),
  ('Lodged', 'Declined', '#E35A57', 5)
on conflict (grp, name) do nothing;
update pipeline.status set sort = 3 where grp = 'Lodged' and name = 'Pre-Approved';
update pipeline.status set sort = 4 where grp = 'Lodged' and name = 'Formal Approval';
