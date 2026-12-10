-- B7-0: the rental is priced at the PICKUP branch. One daily rate and one overdue hourly rate per
-- (branch, vehicle class, effective date). The drop-off fee matrix is unchanged (D-23/D-27).
-- fleet.rate_card is LEGACY after B7: nothing reads it, it is kept and never dropped.
-- Overdue hourly is stored per branch but seeded equal everywhere (150 / 300 / 450).
CREATE TABLE IF NOT EXISTS fleet.branch_rates (
  branch              text NOT NULL REFERENCES fleet.branches(code),
  vehicle_class       text NOT NULL REFERENCES fleet.vehicle_classes(code),
  effective_from      date NOT NULL,
  daily_rate          numeric(10,2) NOT NULL CHECK (daily_rate > 0),
  overdue_hourly_rate numeric(10,2) NOT NULL CHECK (overdue_hourly_rate > 0),
  PRIMARY KEY (branch, vehicle_class, effective_from)
);

INSERT INTO fleet.branch_rates (branch, vehicle_class, effective_from, daily_rate, overdue_hourly_rate) VALUES
  ('QC',   'ECONOMY_SEDAN', '2026-12-01', 1500.00, 150.00),
  ('QC',   'FAMILY_SUV',    '2026-12-01', 2500.00, 300.00),
  ('QC',   'PREMIUM_VAN',   '2026-12-01', 3500.00, 450.00),
  ('MKT',  'ECONOMY_SEDAN', '2026-12-01', 1650.00, 150.00),
  ('MKT',  'FAMILY_SUV',    '2026-12-01', 2750.00, 300.00),
  ('MKT',  'PREMIUM_VAN',   '2026-12-01', 3850.00, 450.00),
  ('NAIA', 'ECONOMY_SEDAN', '2026-12-01', 1800.00, 150.00),
  ('NAIA', 'FAMILY_SUV',    '2026-12-01', 3000.00, 300.00),
  ('NAIA', 'PREMIUM_VAN',   '2026-12-01', 4200.00, 450.00)
ON CONFLICT DO NOTHING;

GRANT SELECT ON fleet.branch_rates TO fleet_svc;
ALTER TABLE fleet.branch_rates ENABLE ROW LEVEL SECURITY;
ALTER TABLE fleet.branch_rates FORCE ROW LEVEL SECURITY;
CREATE POLICY fleet_svc_read ON fleet.branch_rates FOR SELECT TO fleet_svc USING (true);
