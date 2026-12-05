-- B2 (D-24): branch key = short code. Names (and the POC's Pasig) become codes.
UPDATE booking.vehicles SET branch = CASE branch
    WHEN 'Quezon City' THEN 'QC' WHEN 'Makati' THEN 'MKT'
    WHEN 'NAIA Terminal 3' THEN 'NAIA' WHEN 'Pasig' THEN 'NAIA' ELSE branch END;
ALTER TABLE booking.vehicles ADD CONSTRAINT vehicles_branch_code CHECK (branch IN ('QC','MKT','NAIA'));

-- B2 (FR-FLEET-001/003, BR7): vehicle status. MAINTENANCE, OVERDUE and RETIRED vehicles
-- are never offered. Vehicles stay in this schema until D-26 is decided.
ALTER TABLE booking.vehicles ADD COLUMN status text NOT NULL DEFAULT 'AVAILABLE';
ALTER TABLE booking.vehicles ADD CONSTRAINT vehicles_status_check
  CHECK (status IN ('AVAILABLE','RESERVED','RENTED','MAINTENANCE','OVERDUE','RETIRED'));

-- B2 (BR8, D-27): the return branch is stored on the reservation; default = pickup branch.
ALTER TABLE booking.reservations ADD COLUMN return_branch text;
UPDATE booking.reservations r SET return_branch = v.branch
  FROM booking.vehicles v WHERE v.id = r.vehicle_id AND r.return_branch IS NULL;
ALTER TABLE booking.reservations ALTER COLUMN return_branch SET NOT NULL;
ALTER TABLE booking.reservations ADD CONSTRAINT reservations_return_branch_code
  CHECK (return_branch IN ('QC','MKT','NAIA'));
-- TRUE while the cross-branch fee amount is not set (D-23): settled at return (FR-RENT-002).
ALTER TABLE booking.reservations ADD COLUMN dropoff_fee_pending boolean NOT NULL DEFAULT false;

-- B2 (FR-BOOK-005/007, D-28): why and when a reservation was cancelled. An expired hold is
-- CANCELLED with reason HOLD_EXPIRED, so the no_double_booking filter is NOT changed.
ALTER TABLE booking.reservations ADD COLUMN cancel_reason text;
ALTER TABLE booking.reservations ADD CONSTRAINT reservations_cancel_reason_check
  CHECK (cancel_reason IN ('CUSTOMER','HOLD_EXPIRED'));
ALTER TABLE booking.reservations ADD COLUMN cancelled_at timestamptz;

-- Hold sweeper and "my bookings" list.
CREATE INDEX IF NOT EXISTS reservations_pending_hold ON booking.reservations (created_at)
  WHERE status = 'PENDING_PAYMENT';
CREATE INDEX IF NOT EXISTS reservations_customer ON booking.reservations (customer_id, start_at);
