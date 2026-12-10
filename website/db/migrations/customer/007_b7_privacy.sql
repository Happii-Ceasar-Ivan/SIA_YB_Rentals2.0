-- B7-6b (RA 10173): a customer may ask for deletion. The account row stays as a DELETED shell (so consents, the audit
-- log and other services' ids keep a valid owner), its contact data is wiped, and the customer service may DELETE the
-- personal rows of a DELETED user only. consents and audit_log stay append-only.

-- 1. users.status accepts DELETED. The CHECK was created unnamed in 001: find it by its definition, replace it.
DO $$
DECLARE c text;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint
           WHERE conrelid = 'customer.users'::regclass AND contype = 'c'
             AND pg_get_constraintdef(oid) LIKE '%ACTIVE%' AND pg_get_constraintdef(oid) LIKE '%DISABLED%'
  LOOP
    EXECUTE format('ALTER TABLE customer.users DROP CONSTRAINT %I', c);
  END LOOP;
END $$;
ALTER TABLE customer.users DROP CONSTRAINT IF EXISTS users_status_check;
ALTER TABLE customer.users ADD CONSTRAINT users_status_check CHECK (status IN ('ACTIVE','DISABLED','DELETED'));

-- 2. One row per deletion request: when the licence images were removed from MinIO (NULL = still to do).
CREATE TABLE IF NOT EXISTS customer.deletion_requests (
  user_id            uuid PRIMARY KEY REFERENCES customer.users(id),
  requested_at       timestamptz NOT NULL DEFAULT now(),
  objects_removed_at timestamptz,
  event_message_id   text NOT NULL
);
GRANT SELECT, INSERT, UPDATE ON customer.deletion_requests TO customer_svc;
ALTER TABLE customer.deletion_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE customer.deletion_requests FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'customer' AND tablename = 'deletion_requests'
                 AND policyname = 'customer_svc_all') THEN
    CREATE POLICY customer_svc_all ON customer.deletion_requests FOR ALL TO customer_svc USING (true) WITH CHECK (true);
  END IF;
END $$;

-- 3. DELETE on the four personal tables, but only for rows whose user is already DELETED (RESTRICTIVE: ANDed with
--    the FOR ALL policy and the customer scope policy). No other table gets DELETE.
GRANT DELETE ON customer.profiles, customer.licences, customer.refresh_tokens, customer.password_resets TO customer_svc;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['profiles','licences','refresh_tokens','password_resets'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'customer' AND tablename = t
                   AND policyname = t || '_delete_deleted_user_only') THEN
      EXECUTE format('CREATE POLICY %I ON customer.%I AS RESTRICTIVE FOR DELETE TO customer_svc '
                     'USING (user_id IN (SELECT id FROM customer.users WHERE status = ''DELETED''))',
                     t || '_delete_deleted_user_only', t);
    END IF;
  END LOOP;
END $$;
