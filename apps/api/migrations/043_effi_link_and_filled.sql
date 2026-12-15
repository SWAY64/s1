-- The person's record in Effi: one link, opened and copied from the tools row (Sam, 16 Dec 2026).
alter table contacts.contact add column effi_url text;
-- Whether anything has been filled in, so the tools row can show it without opening (decrypting) the Fact Find or
-- Workshop. Null: saved before this, counted as filled until it's next opened or saved.
alter table pipeline.fact_find add column filled boolean;
alter table workshop.contact_board add column filled boolean;
