-- 3D sample cars: booking/010 added cars 61..90 straight into fleet.vehicles and booking.vehicles (no event is sent
-- for them). Copy any fleet vehicle the reporting read model does not have yet, so fleet-status counts match.
-- On a fresh database this copies all vehicles (same as the first fleet resync would); on an existing one only the missing ones.
INSERT INTO reporting.vehicles (vehicle_id, plate, vehicle_class, branch, status, version)
SELECT id, plate, vehicle_class, branch, status, version FROM fleet.vehicles
ON CONFLICT (vehicle_id) DO NOTHING;
