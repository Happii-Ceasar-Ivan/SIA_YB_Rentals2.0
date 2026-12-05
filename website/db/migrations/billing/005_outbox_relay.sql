-- B3-4 (D-07): transactional outbox. Events are inserted in the same transaction as the
-- change; the relay (shared/outbox.py) publishes them in seq order and sets published_at.
-- message_id is the stable id consumers deduplicate on (at-least-once delivery).
ALTER TABLE billing.outbox ADD COLUMN IF NOT EXISTS seq bigserial;
ALTER TABLE billing.outbox ADD COLUMN IF NOT EXISTS message_id text;
ALTER TABLE billing.outbox ADD COLUMN IF NOT EXISTS attempts integer NOT NULL DEFAULT 0;
ALTER TABLE billing.outbox ADD COLUMN IF NOT EXISTS last_error text;
UPDATE billing.outbox SET message_id = id::text WHERE message_id IS NULL;
ALTER TABLE billing.outbox ALTER COLUMN message_id SET NOT NULL;
ALTER TABLE billing.outbox ADD CONSTRAINT outbox_message_id_key UNIQUE (message_id);
DROP INDEX IF EXISTS billing.outbox_unpublished;
CREATE INDEX outbox_unpublished ON billing.outbox (seq) WHERE published_at IS NULL;
GRANT USAGE, SELECT ON SEQUENCE billing.outbox_seq_seq TO billing_svc;
