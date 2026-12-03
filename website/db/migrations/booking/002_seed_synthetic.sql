-- Synthetic fleet (same as poc/db/init.sql): 3 branches x 20 vehicles, plus ~3,000
-- reservations on vehicles 11..60 in 2026. Vehicles 1..10 stay free for tests.
-- Synthetic data only; never import the legacy CSV/.db personal data.
-- Skipped when the fleet already exists (database upgraded from the POC).
INSERT INTO booking.vehicles (plate, vehicle_class, branch, daily_rate, odometer_km)
SELECT 'YB-' || lpad(g::text, 4, '0'),
       (ARRAY['ECONOMY_SEDAN','FAMILY_SUV','PREMIUM_VAN'])[1 + (g % 3)],
       (ARRAY['Quezon City','Makati','Pasig'])[1 + ((g - 1) / 20)],
       (ARRAY[1500, 2500, 3500])[1 + (g % 3)],
       (g * 517) % 32000
FROM generate_series(1, 60) g
WHERE NOT EXISTS (SELECT 1 FROM booking.vehicles);

INSERT INTO booking.reservations (vehicle_id, customer_id, start_at, end_at, status, amount)
SELECT v, 'seed-' || v || '-' || w,
       timestamptz '2026-01-01 08:00+08' + (w * interval '7 days'),
       timestamptz '2026-01-01 08:00+08' + (w * interval '7 days') + interval '3 days',
       'CONFIRMED', 4500
FROM generate_series(11, 60) v, generate_series(0, 59) w
WHERE NOT EXISTS (SELECT 1 FROM booking.reservations WHERE customer_id LIKE 'seed-%');
