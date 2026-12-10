-- B7X-3 (D-65, D-67): retention purge of the billing schema. Money records are deleted 3 years after the latest
-- related date (never PENDING); audit_log after 2 years. Each table gets DELETE through a permissive policy plus a
-- RESTRICTIVE age rule against the DB clock, so even a bug in the job cannot delete a young row. UPDATE and TRUNCATE
-- stay denied. The outbox is not touched (its own B6-7b rule stays).

-- 1. One row per (job, UTC day): the purge runs once per day. 'purge_dry' is the counting-only run.
CREATE TABLE IF NOT EXISTS billing.job_runs (
  job         text NOT NULL CHECK (job IN ('purge','purge_dry')),
  run_hour    timestamptz NOT NULL CHECK (run_hour = date_trunc('hour', run_hour)),
  started_at  timestamptz NOT NULL DEFAULT now(),
  result      jsonb,
  PRIMARY KEY (job, run_hour)
);
GRANT SELECT, INSERT ON billing.job_runs TO billing_svc;
ALTER TABLE billing.job_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing.job_runs FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'billing' AND tablename = 'job_runs'
                 AND policyname = 'billing_svc_read') THEN
    CREATE POLICY billing_svc_read ON billing.job_runs FOR SELECT TO billing_svc USING (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'billing' AND tablename = 'job_runs'
                 AND policyname = 'billing_svc_append') THEN
    CREATE POLICY billing_svc_append ON billing.job_runs FOR INSERT TO billing_svc WITH CHECK (true);
  END IF;
END $$;

-- 2. DELETE by age only.
GRANT DELETE ON billing.invoices, billing.invoice_lines, billing.payments, billing.refunds, billing.audit_log
  TO billing_svc;
DO $$
DECLARE t text;
BEGIN
  -- invoices and refunds already have a FOR ALL permissive policy
  FOREACH t IN ARRAY ARRAY['invoice_lines','payments','audit_log'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'billing' AND tablename = t
                   AND policyname = 'billing_svc_purge') THEN
      EXECUTE format('CREATE POLICY billing_svc_purge ON billing.%I FOR DELETE TO billing_svc USING (true)', t);
    END IF;
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'billing' AND tablename = 'invoices'
                 AND policyname = 'invoices_delete_retention_only') THEN
    CREATE POLICY invoices_delete_retention_only ON billing.invoices AS RESTRICTIVE FOR DELETE TO billing_svc
      USING (status <> 'PENDING'
             AND created_at < now() - interval '3 years'
             AND coalesce(paid_at, created_at) < now() - interval '3 years'
             AND coalesce(voided_at, created_at) < now() - interval '3 years');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'billing' AND tablename = 'invoice_lines'
                 AND policyname = 'invoice_lines_delete_retention_only') THEN
    CREATE POLICY invoice_lines_delete_retention_only ON billing.invoice_lines AS RESTRICTIVE FOR DELETE
      TO billing_svc USING (created_at < now() - interval '3 years');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'billing' AND tablename = 'payments'
                 AND policyname = 'payments_delete_retention_only') THEN
    CREATE POLICY payments_delete_retention_only ON billing.payments AS RESTRICTIVE FOR DELETE TO billing_svc
      USING (received_at < now() - interval '3 years');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'billing' AND tablename = 'refunds'
                 AND policyname = 'refunds_delete_retention_only') THEN
    CREATE POLICY refunds_delete_retention_only ON billing.refunds AS RESTRICTIVE FOR DELETE TO billing_svc
      USING (status <> 'PENDING'
             AND requested_at < now() - interval '3 years'
             AND coalesce(completed_at, requested_at) < now() - interval '3 years');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'billing' AND tablename = 'audit_log'
                 AND policyname = 'audit_log_delete_retention_only') THEN
    CREATE POLICY audit_log_delete_retention_only ON billing.audit_log AS RESTRICTIVE FOR DELETE TO billing_svc
      USING (occurred_at < now() - interval '2 years');
  END IF;
END $$;
