-- B7X-3 (D-65, D-67): retention purge of the fleet schema. audit_log is append-only except for an age-limited DELETE (2 years).

-- B7X-3 (D-65, D-67): one row per (job, UTC day): the purge runs once per day. 'purge_dry' is the counting-only run.
CREATE TABLE IF NOT EXISTS fleet.job_runs (
  job         text NOT NULL CHECK (job IN ('purge','purge_dry')),
  run_hour    timestamptz NOT NULL CHECK (run_hour = date_trunc('hour', run_hour)),
  started_at  timestamptz NOT NULL DEFAULT now(),
  result      jsonb,
  PRIMARY KEY (job, run_hour)
);
GRANT SELECT, INSERT ON fleet.job_runs TO fleet_svc;
ALTER TABLE fleet.job_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE fleet.job_runs FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'fleet' AND tablename = 'job_runs'
                 AND policyname = 'fleet_svc_read') THEN
    CREATE POLICY fleet_svc_read ON fleet.job_runs FOR SELECT TO fleet_svc USING (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'fleet' AND tablename = 'job_runs'
                 AND policyname = 'fleet_svc_append') THEN
    CREATE POLICY fleet_svc_append ON fleet.job_runs FOR INSERT TO fleet_svc WITH CHECK (true);
  END IF;
END $$;

-- DELETE only by age: permissive policy + RESTRICTIVE age rule against the DB clock. UPDATE and TRUNCATE stay denied.
GRANT DELETE ON fleet.audit_log TO fleet_svc;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'fleet' AND tablename = 'audit_log'
                 AND policyname = 'fleet_svc_purge') THEN
    CREATE POLICY fleet_svc_purge ON fleet.audit_log FOR DELETE TO fleet_svc USING (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'fleet' AND tablename = 'audit_log'
                 AND policyname = 'audit_log_delete_retention_only') THEN
    CREATE POLICY audit_log_delete_retention_only ON fleet.audit_log AS RESTRICTIVE FOR DELETE TO fleet_svc
      USING (occurred_at < now() - interval '2 years');
  END IF;
END $$;
