-- B1 (frontend request): SRS §1 branch is NAIA Terminal 3 Office, not "Pasig" (POC seed).
UPDATE booking.vehicles SET branch = 'NAIA Terminal 3' WHERE branch = 'Pasig';
-- B1: the reservation remembers its invoice so GET /reservations/{id} can return it.
ALTER TABLE booking.reservations ADD COLUMN IF NOT EXISTS invoice_id uuid;
