-- B7X-3 (D-65, D-67): retention purge of the customer schema. consents and audit_log stay append-only except for
-- an age-limited DELETE (RESTRICTIVE policy against the DB clock); refresh_tokens and password_resets get the
-- 30-days-after-expiry/use/revoke rule next to the B7-6 erasure rule. UPDATE and TRUNCATE stay denied.

-- 1. One row per (job, UTC day): the purge runs once per day. 'purge_dry' is the counting-only run.
CREATE TABLE IF NOT EXISTS customer.job_runs (
  job         text NOT NULL CHECK (job IN ('purge','purge_dry')),
  run_hour    timestamptz NOT NULL CHECK (run_hour = date_trunc('hour', run_hour)),
  started_at  timestamptz NOT NULL DEFAULT now(),
  result      jsonb,
  PRIMARY KEY (job, run_hour)
);
GRANT SELECT, INSERT ON customer.job_runs TO customer_svc;
ALTER TABLE customer.job_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE customer.job_runs FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'customer' AND tablename = 'job_runs'
                 AND policyname = 'customer_svc_read') THEN
    CREATE POLICY customer_svc_read ON customer.job_runs FOR SELECT TO customer_svc USING (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'customer' AND tablename = 'job_runs'
                 AND policyname = 'customer_svc_append') THEN
    CREATE POLICY customer_svc_append ON customer.job_runs FOR INSERT TO customer_svc WITH CHECK (true);
  END IF;
END $$;

-- 2. DELETE on consents and audit_log, only by age (permissive policy + RESTRICTIVE age rule).
GRANT DELETE ON customer.consents, customer.audit_log TO customer_svc;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['consents','audit_log'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'customer' AND tablename = t
                   AND policyname = 'customer_svc_purge') THEN
      EXECUTE format('CREATE POLICY customer_svc_purge ON customer.%I FOR DELETE TO customer_svc USING (true)', t);
    END IF;
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'customer' AND tablename = 'consents'
                 AND policyname = 'consents_delete_retention_only') THEN
    CREATE POLICY consents_delete_retention_only ON customer.consents AS RESTRICTIVE FOR DELETE TO customer_svc
      USING (user_id IN (SELECT u.id FROM customer.users u
                         JOIN customer.deletion_requests d ON d.user_id = u.id
                         WHERE u.status = 'DELETED' AND d.requested_at < now() - interval '3 years'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'customer' AND tablename = 'audit_log'
                 AND policyname = 'audit_log_delete_retention_only') THEN
    CREATE POLICY audit_log_delete_retention_only ON customer.audit_log AS RESTRICTIVE FOR DELETE TO customer_svc
      USING (occurred_at < now() - interval '2 years');
  END IF;
END $$;

-- 3. Tokens and reset links: erasure of a DELETED user (B7-6) OR 30 days after expiry, use and revoke.
DROP POLICY IF EXISTS refresh_tokens_delete_deleted_user_only ON customer.refresh_tokens;
DROP POLICY IF EXISTS refresh_tokens_delete_deleted_user_or_expired ON customer.refresh_tokens;
CREATE POLICY refresh_tokens_delete_deleted_user_or_expired ON customer.refresh_tokens AS RESTRICTIVE
  FOR DELETE TO customer_svc
  USING (user_id IN (SELECT id FROM customer.users WHERE status = 'DELETED')
         OR (expires_at < now() - interval '30 days'
             AND coalesce(used_at, expires_at) < now() - interval '30 days'
             AND coalesce(revoked_at, expires_at) < now() - interval '30 days'));

DROP POLICY IF EXISTS password_resets_delete_deleted_user_only ON customer.password_resets;
DROP POLICY IF EXISTS password_resets_delete_deleted_user_or_expired ON customer.password_resets;
CREATE POLICY password_resets_delete_deleted_user_or_expired ON customer.password_resets AS RESTRICTIVE
  FOR DELETE TO customer_svc
  USING (user_id IN (SELECT id FROM customer.users WHERE status = 'DELETED')
         OR (expires_at < now() - interval '30 days'
             AND coalesce(used_at, expires_at) < now() - interval '30 days'));
