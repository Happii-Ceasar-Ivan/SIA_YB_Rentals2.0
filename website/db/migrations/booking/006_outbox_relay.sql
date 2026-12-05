-- B3-4 (D-07): transactional outbox. Events are inserted in the same transaction as the
-- change; the relay (shared/outbox.py) publishes them in seq order and sets published_at.
-- message_id is the stable id consumers deduplicate on (at-least-once delivery).
ALTER TABLE booking.outbox ADD COLUMN IF NOT EXISTS seq bigserial;
ALTER TABLE booking.outbox ADD COLUMN IF NOT EXISTS message_id text;
ALTER TABLE booking.outbox ADD COLUMN IF NOT EXISTS attempts integer NOT NULL DEFAULT 0;
ALTER TABLE booking.outbox ADD COLUMN IF NOT EXISTS last_error text;
UPDATE booking.outbox SET message_id = id::text WHERE message_id IS NULL;
ALTER TABLE booking.outbox ALTER COLUMN message_id SET NOT NULL;
ALTER TABLE booking.outbox ADD CONSTRAINT outbox_message_id_key UNIQUE (message_id);
DROP INDEX IF EXISTS booking.outbox_unpublished;
CREATE INDEX outbox_unpublished ON booking.outbox (seq) WHERE published_at IS NULL;
GRANT USAGE, SELECT ON SEQUENCE booking.outbox_seq_seq TO booking_svc;
