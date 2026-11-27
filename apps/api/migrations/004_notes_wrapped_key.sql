-- Initial Call notes: store the KMS-wrapped one-time key beside each block
-- (envelope encryption). Null for blocks written with the local development key.
alter table pipeline.call_notes add column wrapped_key bytea;
