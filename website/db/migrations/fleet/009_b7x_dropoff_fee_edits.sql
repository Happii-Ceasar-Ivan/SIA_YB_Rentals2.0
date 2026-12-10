-- B7X-1 (D-66, FR-ADM-003, BR8): the owner schedules drop-off fees from a future Asia/Manila date, like
-- rates (008). Fees get an effective date: the row with the latest effective_from <= today applies.
-- The 3 seed rows are backfilled with 2026-12-01 and keep fee NULL = not set yet (D-23).
ALTER TABLE fleet.dropoff_fees ADD COLUMN IF NOT EXISTS effective_from date NOT NULL DEFAULT '2026-12-01';
ALTER TABLE fleet.dropoff_fees ALTER COLUMN effective_from DROP DEFAULT;

-- Swap the primary key only while it is still the 2-column one (idempotent).
DO $$
BEGIN
  IF (SELECT count(*) FROM pg_constraint c
      WHERE c.conrelid = 'fleet.dropoff_fees'::regclass AND c.contype = 'p'
        AND array_length(c.conkey, 1) = 2) = 1 THEN
    ALTER TABLE fleet.dropoff_fees DROP CONSTRAINT dropoff_fees_pkey;
    ALTER TABLE fleet.dropoff_fees ADD PRIMARY KEY (branch_a, branch_b, effective_from);
  END IF;
END $$;

-- INSERT only, never UPDATE or DELETE (append-only; FORCE RLS is already on).
GRANT INSERT ON fleet.dropoff_fees TO fleet_svc;

-- RLS: only a FUTURE date and a real amount, so a service bug can never rewrite today's or a past fee.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'fleet' AND tablename = 'dropoff_fees'
                 AND policyname = 'fleet_svc_insert_future') THEN
    CREATE POLICY fleet_svc_insert_future ON fleet.dropoff_fees FOR INSERT TO fleet_svc
      WITH CHECK (effective_from > (now() AT TIME ZONE 'Asia/Manila')::date AND fee IS NOT NULL);
  END IF;
END $$;
