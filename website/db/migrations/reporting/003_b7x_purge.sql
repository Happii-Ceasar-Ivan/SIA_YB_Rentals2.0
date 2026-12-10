-- B7X-3 (D-65, D-67): retention purge of the reporting schema. audit_log is append-only except for an age-limited DELETE (2 years).

-- B7X-3 (D-65, D-67): one row per (job, UTC day): the purge runs once per day. 'purge_dry' is the counting-only run.
CREATE TABLE IF NOT EXISTS reporting.job_runs (
  job         text NOT NULL CHECK (job IN ('purge','purge_dry')),
  run_hour    timestamptz NOT NULL CHECK (run_hour = date_trunc('hour', run_hour)),
  started_at  timestamptz NOT NULL DEFAULT now(),
  result      jsonb,
  PRIMARY KEY (job, run_hour)
);
GRANT SELECT, INSERT ON reporting.job_runs TO reporting_svc;
ALTER TABLE reporting.job_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE reporting.job_runs FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'reporting' AND tablename = 'job_runs'
                 AND policyname = 'reporting_svc_read') THEN
    CREATE POLICY reporting_svc_read ON reporting.job_runs FOR SELECT TO reporting_svc USING (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'reporting' AND tablename = 'job_runs'
                 AND policyname = 'reporting_svc_append') THEN
    CREATE POLICY reporting_svc_append ON reporting.job_runs FOR INSERT TO reporting_svc WITH CHECK (true);
  END IF;
END $$;

-- DELETE only by age: permissive policy + RESTRICTIVE age rule against the DB clock. UPDATE and TRUNCATE stay denied.
GRANT DELETE ON reporting.audit_log TO reporting_svc;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'reporting' AND tablename = 'audit_log'
                 AND policyname = 'reporting_svc_purge') THEN
    CREATE POLICY reporting_svc_purge ON reporting.audit_log FOR DELETE TO reporting_svc USING (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'reporting' AND tablename = 'audit_log'
                 AND policyname = 'audit_log_delete_retention_only') THEN
    CREATE POLICY audit_log_delete_retention_only ON reporting.audit_log AS RESTRICTIVE FOR DELETE TO reporting_svc
      USING (occurred_at < now() - interval '2 years');
  END IF;
END $$;
