-- B4 (FR-RENT-001/002): a reservation is ACTIVE while the car is out and COMPLETED after
-- return. no_double_booking is untouched: its filter is status <> 'CANCELLED', so both
-- statuses keep blocking their time range.
ALTER TABLE booking.reservations DROP CONSTRAINT IF EXISTS reservations_status_check;
ALTER TABLE booking.reservations ADD CONSTRAINT reservations_status_check
  CHECK (status IN ('PENDING_PAYMENT','CONFIRMED','ACTIVE','COMPLETED','CANCELLED'));

-- B4: a desk agent can cancel for a customer (reason STAFF).
ALTER TABLE booking.reservations DROP CONSTRAINT IF EXISTS reservations_cancel_reason_check;
ALTER TABLE booking.reservations ADD CONSTRAINT reservations_cancel_reason_check
  CHECK (cancel_reason IN ('CUSTOMER','HOLD_EXPIRED','STAFF'));
