-- B4-3 (FR-MAINT-001/002, BR3): PMS counts kilometres since the last service.
-- since_pms = odometer_km - odometer_at_last_pms, judged by rules/pms.py (OK / WARNING / DUE).
ALTER TABLE fleet.vehicles ADD COLUMN odometer_at_last_pms integer NOT NULL DEFAULT 0
  CHECK (odometer_at_last_pms >= 0);
-- Time of the newest rental event applied (released/overdue/returned). Events arrive at least
-- once and maybe out of order: an event older than this is ignored.
ALTER TABLE fleet.vehicles ADD COLUMN rental_event_at timestamptz;
ALTER TABLE fleet.vehicles ADD CONSTRAINT vehicles_pms_not_ahead
  CHECK (odometer_at_last_pms <= odometer_km);

CREATE TABLE fleet.maintenance_records (
  id           bigserial PRIMARY KEY,
  vehicle_id   integer NOT NULL REFERENCES fleet.vehicles(id),
  kind         text NOT NULL DEFAULT 'PMS' CHECK (kind IN ('PMS')),
  odometer_km  integer NOT NULL CHECK (odometer_km >= 0),
  notes        text CHECK (notes IS NULL OR length(notes) <= 1000),
  recorded_by  text NOT NULL,
  performed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX maintenance_vehicle ON fleet.maintenance_records (vehicle_id, performed_at DESC);
GRANT SELECT, INSERT ON fleet.maintenance_records TO fleet_svc;
GRANT USAGE, SELECT ON SEQUENCE fleet.maintenance_records_id_seq TO fleet_svc;
ALTER TABLE fleet.maintenance_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE fleet.maintenance_records FORCE ROW LEVEL SECURITY;
CREATE POLICY fleet_svc_read   ON fleet.maintenance_records FOR SELECT TO fleet_svc USING (true);
CREATE POLICY fleet_svc_append ON fleet.maintenance_records FOR INSERT TO fleet_svc WITH CHECK (true);
