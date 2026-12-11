-- B7X-3 (D-65, D-67): retention purge of the notification schema. emails (1 year), deliveries (1 year) and audit_log (2 years)
-- get an age-limited DELETE. failures and outbox are unchanged.

-- B7X-3 (D-65, D-67): one row per (job, UTC day): the purge runs once per day. 'purge_dry' is the counting-only run.
CREATE TABLE IF NOT EXISTS notification.job_runs (
  job         text NOT NULL CHECK (job IN ('purge','purge_dry')),
  run_hour    timestamptz NOT NULL CHECK (run_hour = date_trunc('hour', run_hour)),
  started_at  timestamptz NOT NULL DEFAULT now(),
  result      jsonb,
  PRIMARY KEY (job, run_hour)
);
GRANT SELECT, INSERT ON notification.job_runs TO notification_svc;
ALTER TABLE notification.job_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification.job_runs FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'notification' AND tablename = 'job_runs'
                 AND policyname = 'notification_svc_read') THEN
    CREATE POLICY notification_svc_read ON notification.job_runs FOR SELECT TO notification_svc USING (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'notification' AND tablename = 'job_runs'
                 AND policyname = 'notification_svc_append') THEN
    CREATE POLICY notification_svc_append ON notification.job_runs FOR INSERT TO notification_svc WITH CHECK (true);
  END IF;
END $$;

-- emails already has a permissive FOR ALL policy (002), so only the RESTRICTIVE rule is added there.
-- DELETE only by age: permissive policy + RESTRICTIVE age rule against the DB clock. UPDATE and TRUNCATE stay denied.
GRANT DELETE ON notification.emails, notification.deliveries, notification.audit_log TO notification_svc;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'notification' AND tablename = 'emails'
                 AND policyname = 'emails_delete_retention_only') THEN
    CREATE POLICY emails_delete_retention_only ON notification.emails AS RESTRICTIVE FOR DELETE TO notification_svc
      USING (created_at < now() - interval '1 year' AND coalesce(sent_at, created_at) < now() - interval '1 year');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'notification' AND tablename = 'deliveries'
                 AND policyname = 'notification_svc_purge') THEN
    CREATE POLICY notification_svc_purge ON notification.deliveries FOR DELETE TO notification_svc USING (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'notification' AND tablename = 'deliveries'
                 AND policyname = 'deliveries_delete_retention_only') THEN
    CREATE POLICY deliveries_delete_retention_only ON notification.deliveries AS RESTRICTIVE FOR DELETE TO notification_svc
      USING (delivered_at < now() - interval '1 year');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'notification' AND tablename = 'audit_log'
                 AND policyname = 'notification_svc_purge') THEN
    CREATE POLICY notification_svc_purge ON notification.audit_log FOR DELETE TO notification_svc USING (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'notification' AND tablename = 'audit_log'
                 AND policyname = 'audit_log_delete_retention_only') THEN
    CREATE POLICY audit_log_delete_retention_only ON notification.audit_log AS RESTRICTIVE FOR DELETE TO notification_svc
      USING (occurred_at < now() - interval '2 years');
  END IF;
END $$;
