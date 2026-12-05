-- B5 (B4 handoff, "customers cannot find their RETURN invoice"): booking remembers the id of the second
-- invoice (penalty / drop-off extra) that rental sends in rental.returned. The customer then reads the
-- amount and status from GET /invoices/{id} and pays it with POST /invoices/{id}/checkout.
ALTER TABLE booking.reservations ADD COLUMN return_invoice_id uuid;
