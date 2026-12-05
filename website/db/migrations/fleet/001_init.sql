-- B2 fleet schema (D-25): branches, vehicle classes and the rate card. Branch key is the
-- short code (D-24). Drop-off fees are a symmetric matrix, one row per unordered pair,
-- same branch = 0 in code, amounts NULL until the team sets them (D-23).
-- Vehicles stay in booking.vehicles until D-26 is decided.
CREATE SCHEMA IF NOT EXISTS fleet;

CREATE TABLE IF NOT EXISTS fleet.branches (
  code       text PRIMARY KEY CHECK (code ~ '^[A-Z]{2,5}$'),
  name       text NOT NULL UNIQUE,
  address    text NOT NULL,
  district   text NOT NULL,
  hours      text NOT NULL,
  phone      text NOT NULL,
  lat        numeric(9,6) NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng        numeric(9,6) NOT NULL CHECK (lng BETWEEN -180 AND 180),
  sort_order integer NOT NULL
);

CREATE TABLE IF NOT EXISTS fleet.vehicle_classes (
  code          text PRIMARY KEY CHECK (code IN ('ECONOMY_SEDAN','FAMILY_SUV','PREMIUM_VAN')),
  model         text NOT NULL,
  seats         integer NOT NULL CHECK (seats > 0),
  transmissions text[] NOT NULL CHECK (cardinality(transmissions) > 0
                                       AND transmissions <@ ARRAY['AUTOMATIC','MANUAL']),
  sort_order    integer NOT NULL
);

-- One row per class per effective date; the row with the latest effective_from <= today applies.
CREATE TABLE IF NOT EXISTS fleet.rate_card (
  vehicle_class       text NOT NULL REFERENCES fleet.vehicle_classes(code),
  effective_from      date NOT NULL,
  daily_rate          numeric(10,2) NOT NULL CHECK (daily_rate > 0),
  overdue_hourly_rate numeric(10,2) NOT NULL CHECK (overdue_hourly_rate > 0),
  PRIMARY KEY (vehicle_class, effective_from)
);

CREATE TABLE IF NOT EXISTS fleet.dropoff_fees (
  branch_a text NOT NULL REFERENCES fleet.branches(code),
  branch_b text NOT NULL REFERENCES fleet.branches(code),
  fee      numeric(10,2) CHECK (fee IS NULL OR fee >= 0),   -- NULL = not set yet (D-23)
  PRIMARY KEY (branch_a, branch_b),
  CHECK (branch_a < branch_b)                               -- symmetric: one row per pair
);

CREATE TABLE IF NOT EXISTS fleet.audit_log (
  id          bigserial PRIMARY KEY,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  actor       text NOT NULL,
  action      text NOT NULL,
  entity      text NOT NULL,
  entity_id   text NOT NULL,
  trace_id    text,
  details     jsonb NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE IF NOT EXISTS fleet.outbox (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  routing_key  text NOT NULL,
  payload      jsonb NOT NULL,
  headers      jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at   timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz
);

-- Seed (SRS §1 branches; class details and rates from the F1 mock, team to confirm).
INSERT INTO fleet.branches (code, name, address, district, hours, phone, lat, lng, sort_order) VALUES
  ('QC',   'Quezon City',     'G/F Sample Plaza, Timog Avenue, Diliman', 'Quezon City', 'Daily 7:00 to 21:00', '+63 2 5555 0101', 14.6345, 121.0361, 1),
  ('MKT',  'Makati',          'G/F Example Tower, Ayala Avenue',         'Makati City', 'Daily 7:00 to 21:00', '+63 2 5555 0102', 14.5566, 121.0237, 2),
  ('NAIA', 'NAIA Terminal 3', 'Arrivals Level, Terminal 3, NAIA Road',   'Pasay City',  'Daily 5:00 to 23:00', '+63 2 5555 0103', 14.5201, 121.0171, 3)
ON CONFLICT (code) DO NOTHING;

INSERT INTO fleet.vehicle_classes (code, model, seats, transmissions, sort_order) VALUES
  ('ECONOMY_SEDAN', 'Toyota Vios or similar',        5,  ARRAY['AUTOMATIC','MANUAL'], 1),
  ('FAMILY_SUV',    'Toyota Innova or similar',      7,  ARRAY['AUTOMATIC'],          2),
  ('PREMIUM_VAN',   'Nissan Urvan NV350 or similar', 15, ARRAY['AUTOMATIC'],          3)
ON CONFLICT (code) DO NOTHING;

-- BR2 overdue rates 150 / 300 / 450; daily rates as the POC fleet seed.
INSERT INTO fleet.rate_card (vehicle_class, effective_from, daily_rate, overdue_hourly_rate) VALUES
  ('ECONOMY_SEDAN', '2026-12-01', 1500, 150),
  ('FAMILY_SUV',    '2026-12-01', 2500, 300),
  ('PREMIUM_VAN',   '2026-12-01', 3500, 450)
ON CONFLICT DO NOTHING;

INSERT INTO fleet.dropoff_fees (branch_a, branch_b, fee) VALUES
  ('MKT', 'QC', NULL), ('MKT', 'NAIA', NULL), ('NAIA', 'QC', NULL)
ON CONFLICT DO NOTHING;

-- Least privilege: in B2 fleet_svc only reads the rate data (FR-ADM-003 edits come later).
GRANT USAGE ON SCHEMA fleet TO fleet_svc;
GRANT SELECT ON fleet.branches, fleet.vehicle_classes, fleet.rate_card, fleet.dropoff_fees TO fleet_svc;
GRANT SELECT, INSERT ON fleet.audit_log TO fleet_svc;
GRANT SELECT, INSERT, UPDATE ON fleet.outbox TO fleet_svc;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA fleet TO fleet_svc;

ALTER TABLE fleet.branches        ENABLE ROW LEVEL SECURITY;
ALTER TABLE fleet.branches        FORCE ROW LEVEL SECURITY;
ALTER TABLE fleet.vehicle_classes ENABLE ROW LEVEL SECURITY;
ALTER TABLE fleet.vehicle_classes FORCE ROW LEVEL SECURITY;
ALTER TABLE fleet.rate_card       ENABLE ROW LEVEL SECURITY;
ALTER TABLE fleet.rate_card       FORCE ROW LEVEL SECURITY;
ALTER TABLE fleet.dropoff_fees    ENABLE ROW LEVEL SECURITY;
ALTER TABLE fleet.dropoff_fees    FORCE ROW LEVEL SECURITY;
ALTER TABLE fleet.audit_log       ENABLE ROW LEVEL SECURITY;
ALTER TABLE fleet.audit_log       FORCE ROW LEVEL SECURITY;
ALTER TABLE fleet.outbox          ENABLE ROW LEVEL SECURITY;
ALTER TABLE fleet.outbox          FORCE ROW LEVEL SECURITY;

CREATE POLICY fleet_svc_read ON fleet.branches        FOR SELECT TO fleet_svc USING (true);
CREATE POLICY fleet_svc_read ON fleet.vehicle_classes FOR SELECT TO fleet_svc USING (true);
CREATE POLICY fleet_svc_read ON fleet.rate_card       FOR SELECT TO fleet_svc USING (true);
CREATE POLICY fleet_svc_read ON fleet.dropoff_fees    FOR SELECT TO fleet_svc USING (true);
CREATE POLICY fleet_svc_read   ON fleet.audit_log FOR SELECT TO fleet_svc USING (true);
CREATE POLICY fleet_svc_append ON fleet.audit_log FOR INSERT TO fleet_svc WITH CHECK (true);
CREATE POLICY fleet_svc_all    ON fleet.outbox    FOR ALL    TO fleet_svc USING (true) WITH CHECK (true);
