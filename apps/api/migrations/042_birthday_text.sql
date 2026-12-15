-- DOB can be a full date, a month and year, a year, or an age kept with the month it was given ("34y@2026-12"),
-- as in the Fact Find (Sam, 15 Dec 2026). Dates already saved stay as yyyy-mm-dd.
alter table contacts.contact alter column birthday type text using to_char(birthday, 'YYYY-MM-DD');
