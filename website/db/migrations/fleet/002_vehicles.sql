-- B2 (D-26): fleet.vehicles is the master vehicle record (FR-FLEET-001/002).
-- booking.vehicles becomes a read copy with the SAME ids (kept in step by the
-- fleet.vehicle.upserted event), so booking.reservations' FK and no_double_booking stay as is.
-- Rows are copied from booking.vehicles by booking/005 (booking runs after fleet).
CREATE TABLE IF NOT EXISTS fleet.vehicles (
  id            serial PRIMARY KEY,
  plate         text NOT NULL UNIQUE,
  vehicle_class text NOT NULL REFERENCES fleet.vehicle_classes(code),
  branch        text NOT NULL REFERENCES fleet.branches(code),
  odometer_km   integer NOT NULL DEFAULT 0 CHECK (odometer_km >= 0),
  status        text NOT NULL DEFAULT 'AVAILABLE'
                CHECK (status IN ('AVAILABLE','RESERVED','RENTED','MAINTENANCE','OVERDUE','RETIRED')),
  version       integer NOT NULL DEFAULT 1,   -- +1 on every change; booking applies only newer versions
  updated_at    timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE ON fleet.vehicles TO fleet_svc;
GRANT USAGE, SELECT ON SEQUENCE fleet.vehicles_id_seq TO fleet_svc;
ALTER TABLE fleet.vehicles ENABLE ROW LEVEL SECURITY;
ALTER TABLE fleet.vehicles FORCE ROW LEVEL SECURITY;
CREATE POLICY fleet_svc_all ON fleet.vehicles FOR ALL TO fleet_svc USING (true) WITH CHECK (true);
