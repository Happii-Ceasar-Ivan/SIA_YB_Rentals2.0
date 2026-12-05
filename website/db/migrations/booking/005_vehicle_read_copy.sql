-- B2 (D-26): booking.vehicles is now a read copy of fleet.vehicles (same ids).
-- Copy the existing fleet into the master once, and align the master's id sequence.
INSERT INTO fleet.vehicles (id, plate, vehicle_class, branch, odometer_km, status)
SELECT id, plate, vehicle_class, branch, odometer_km, status FROM booking.vehicles
ON CONFLICT (id) DO NOTHING;
SELECT setval('fleet.vehicles_id_seq', greatest((SELECT max(id) FROM fleet.vehicles), 1));

-- Version of the master row this copy reflects (out-of-order events are ignored).
ALTER TABLE booking.vehicles ADD COLUMN version integer NOT NULL DEFAULT 1;
-- Legacy column: prices come from the fleet rate card (D-25); new copies leave it NULL.
ALTER TABLE booking.vehicles ALTER COLUMN daily_rate DROP NOT NULL;
