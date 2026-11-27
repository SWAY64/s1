-- Initial Call notes: safe saving from more than one device, and the
-- "Referral fee payable" tick box.

-- Each save moves the notes on by one. A device saving from an older copy is
-- told, instead of silently overwriting what another device wrote.
alter table pipeline.call_notes add column rev integer not null default 1;

-- Whether a referral fee is payable on this loan. On by default; unticked for
-- the ones where the referrer isn't being paid.
alter table pipeline.record add column referral_fee_payable boolean not null default true;
