-- B5 (FR-NOTIF-001): pickup reminder 24 h before start, once per rental, by an hourly job that
-- uses the same exactly-once job_runs mechanism as overdue and pms.
ALTER TABLE rental.job_runs DROP CONSTRAINT job_runs_job_check;
ALTER TABLE rental.job_runs ADD CONSTRAINT job_runs_job_check CHECK (job IN ('overdue','pms','reminder'));
ALTER TABLE rental.rentals ADD COLUMN reminder_sent_at timestamptz;
CREATE INDEX rentals_reminder_due ON rental.rentals (start_at) WHERE status = 'READY' AND reminder_sent_at IS NULL;
