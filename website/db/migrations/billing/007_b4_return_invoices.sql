-- B4 (D-33): fees found at return (penalty, drop-off) go on a SECOND invoice of kind RETURN,
-- so a PAID invoice never changes. One invoice per (reservation, kind).
ALTER TABLE billing.invoices ADD COLUMN kind text NOT NULL DEFAULT 'RESERVATION'
  CHECK (kind IN ('RESERVATION','RETURN'));
ALTER TABLE billing.invoices ADD COLUMN rental_id uuid;
ALTER TABLE billing.invoices DROP CONSTRAINT invoices_reservation_id_key;
ALTER TABLE billing.invoices ADD CONSTRAINT invoices_reservation_kind_key UNIQUE (reservation_id, kind);
ALTER TABLE billing.invoices ADD CONSTRAINT invoices_return_has_rental
  CHECK (kind = 'RESERVATION' OR rental_id IS NOT NULL);
