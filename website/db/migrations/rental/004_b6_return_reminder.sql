-- B6-7b (D-43): one reminder per unpaid RETURN invoice, 24 h after the return, by the hourly job
-- `return_reminder` (same exactly-once job_runs mechanism as overdue, pms and reminder).
ALTER TABLE rental.job_runs DROP CONSTRAINT job_runs_job_check;
ALTER TABLE rental.job_runs ADD CONSTRAINT job_runs_job_check
  CHECK (job IN ('overdue','pms','reminder','return_reminder'));
-- When the job HANDLED the return invoice: the reminder was published, or it was skipped because
-- billing said the invoice is no longer payable (PAID, VOID, REFUNDED, not found). Either way never again.
ALTER TABLE rental.rentals ADD COLUMN return_reminder_sent_at timestamptz;
COMMENT ON COLUMN rental.rentals.return_reminder_sent_at IS
  'B6 D-43: return_reminder job handled this return invoice (reminder published, or skipped because not payable)';
CREATE INDEX rentals_return_reminder_due ON rental.rentals (returned_at)
  WHERE return_invoice_id IS NOT NULL AND return_reminder_sent_at IS NULL;
