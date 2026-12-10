-- B7-2 (FR-ADM-003, BR8): the owner schedules new rates. Supersedes D-52 for INSERT only: fleet_svc
-- gets INSERT on fleet.branch_rates, never UPDATE or DELETE (rows are append-only; FORCE RLS is already on).
-- RLS allows an INSERT only for a date AFTER today in Asia/Manila, so the service (even with a bug)
-- can never rewrite today's or a past price. No table CHECK: current_date is not immutable and would
-- reject the 2026-12-01 seed on a fresh rebuild.
GRANT INSERT ON fleet.branch_rates TO fleet_svc;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'fleet' AND tablename = 'branch_rates'
                 AND policyname = 'fleet_svc_insert_future') THEN
    CREATE POLICY fleet_svc_insert_future ON fleet.branch_rates FOR INSERT TO fleet_svc
      WITH CHECK (effective_from > (now() AT TIME ZONE 'Asia/Manila')::date);
  END IF;
END $$;
