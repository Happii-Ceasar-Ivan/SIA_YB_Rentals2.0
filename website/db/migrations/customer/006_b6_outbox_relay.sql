-- B6 staff alert: customer.outbox (created empty in 001, never used) becomes a real relayed outbox like the
-- other services' (fleet 003 + 006): seq for publish order, message_id for consumer de-duplication,
-- attempts/last_error for the relay. The same file adds the published-row cleanup: customer_svc may DELETE
-- from its outbox only, and only rows already published (RESTRICTIVE policy ANDed with the FOR ALL policy);
-- every other customer table keeps no DELETE, and TRUNCATE stays denied.
ALTER TABLE customer.outbox ADD COLUMN IF NOT EXISTS seq bigserial;
ALTER TABLE customer.outbox ADD COLUMN IF NOT EXISTS message_id text;
ALTER TABLE customer.outbox ADD COLUMN IF NOT EXISTS attempts integer NOT NULL DEFAULT 0;
ALTER TABLE customer.outbox ADD COLUMN IF NOT EXISTS last_error text;
UPDATE customer.outbox SET message_id = id::text WHERE message_id IS NULL;
ALTER TABLE customer.outbox ALTER COLUMN message_id SET NOT NULL;
ALTER TABLE customer.outbox ADD CONSTRAINT outbox_message_id_key UNIQUE (message_id);
DROP INDEX IF EXISTS customer.outbox_unpublished;
CREATE INDEX outbox_unpublished ON customer.outbox (seq) WHERE published_at IS NULL;
GRANT USAGE, SELECT ON SEQUENCE customer.outbox_seq_seq TO customer_svc;

GRANT DELETE ON customer.outbox TO customer_svc;
CREATE POLICY customer_svc_delete_published_only ON customer.outbox AS RESTRICTIVE
  FOR DELETE TO customer_svc USING (published_at IS NOT NULL);
