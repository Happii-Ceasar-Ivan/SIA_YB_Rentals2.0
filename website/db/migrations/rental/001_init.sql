-- B4 rental schema (FR-RENT-001..004, FR-DMG-001, NFR-REL-002).
-- A rental is created from booking.confirmed (state READY) and is the record of the car
-- actually leaving and coming back. Customer, billing, fleet and booking data stay in their
-- own schemas: this service keeps ids and a snapshot of what it needs for the desk.
CREATE SCHEMA IF NOT EXISTS rental;

CREATE TABLE rental.rentals (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reservation_id     uuid NOT NULL UNIQUE,
  vehicle_id         integer NOT NULL,
  plate              text NOT NULL,
  vehicle_class      text NOT NULL,
  customer_id        text NOT NULL,
  invoice_id         uuid,
  pickup_branch      text NOT NULL CHECK (pickup_branch IN ('QC','MKT','NAIA')),
  planned_return_branch text NOT NULL CHECK (planned_return_branch IN ('QC','MKT','NAIA')),
  start_at           timestamptz NOT NULL,
  end_at             timestamptz NOT NULL,
  status             text NOT NULL DEFAULT 'READY'
                     CHECK (status IN ('READY','RELEASED','OVERDUE','RETURNED','CANCELLED')),
  released_at        timestamptz,
  released_by        text,
  release_odometer_km integer CHECK (release_odometer_km >= 0),
  release_fuel       text CHECK (release_fuel IN ('EMPTY','QUARTER','HALF','THREE_QUARTER','FULL')),
  overdue_at         timestamptz,                    -- when the scheduler first marked it
  returned_at        timestamptz,
  returned_by        text,
  return_branch      text CHECK (return_branch IN ('QC','MKT','NAIA')),   -- where the car really came back
  return_odometer_km integer CHECK (return_odometer_km >= 0),
  return_fuel        text CHECK (return_fuel IN ('EMPTY','QUARTER','HALF','THREE_QUARTER','FULL')),
  hours_late         integer CHECK (hours_late >= 0),
  dropoff_pending    boolean NOT NULL DEFAULT false, -- cross-branch return while the BR8 amount is NULL (D-23/D-27)
  return_invoice_id  uuid,                           -- second invoice for penalty/fees (D-33)
  created_at         timestamptz NOT NULL DEFAULT now(),
  CHECK (status NOT IN ('RELEASED','OVERDUE','RETURNED') OR released_at IS NOT NULL),
  CHECK (status <> 'RETURNED' OR (returned_at IS NOT NULL AND return_branch IS NOT NULL
                                  AND return_odometer_km IS NOT NULL AND return_fuel IS NOT NULL))
);
-- Desk lists and the scheduler.
CREATE INDEX rentals_branch_status ON rental.rentals (pickup_branch, status, start_at);
CREATE INDEX rentals_open_end ON rental.rentals (end_at) WHERE status = 'RELEASED';
-- One car cannot be out on two rentals at once (belt and braces; booking's guard is the real one).
CREATE UNIQUE INDEX rentals_one_open_per_vehicle ON rental.rentals (vehicle_id)
  WHERE status IN ('RELEASED','OVERDUE');

-- Condition photos (pickup, return, damage). Only object keys: the images live in the private bucket.
CREATE TABLE rental.photos (
  id          bigserial PRIMARY KEY,
  rental_id   uuid NOT NULL REFERENCES rental.rentals(id),
  phase       text NOT NULL CHECK (phase IN ('PICKUP','RETURN','DAMAGE')),
  angle       text NOT NULL CHECK (angle IN ('FRONT','REAR','LEFT','RIGHT','DETAIL')),
  object_key  text NOT NULL UNIQUE,
  uploaded_by text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX photos_rental ON rental.photos (rental_id, phase);

CREATE TABLE rental.damage_reports (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rental_id   uuid NOT NULL UNIQUE REFERENCES rental.rentals(id),   -- one report per return
  vehicle_id  integer NOT NULL,
  severity    text NOT NULL CHECK (severity IN ('MINOR','MODERATE','SEVERE')),
  notes       text NOT NULL CHECK (length(notes) BETWEEN 3 AND 2000),
  reported_by text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE rental.idempotency_keys (
  key             text PRIMARY KEY,
  request_hash    text NOT NULL,
  response_status integer NOT NULL,
  response_body   jsonb NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);

-- NFR-REL-002: one row per (job, hour). The unique key is what makes a catch-up run each
-- missed hour exactly once, even with two scheduler processes.
CREATE TABLE rental.job_runs (
  job         text NOT NULL CHECK (job IN ('overdue','pms')),
  run_hour    timestamptz NOT NULL CHECK (run_hour = date_trunc('hour', run_hour)),
  started_at  timestamptz NOT NULL DEFAULT now(),
  result      jsonb NOT NULL DEFAULT '{}'::jsonb,
  PRIMARY KEY (job, run_hour)
);

CREATE TABLE rental.audit_log (
  id          bigserial PRIMARY KEY,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  actor       text NOT NULL,
  action      text NOT NULL,
  entity      text NOT NULL,
  entity_id   text NOT NULL,
  trace_id    text,
  details     jsonb NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE rental.outbox (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  routing_key  text NOT NULL,
  payload      jsonb NOT NULL,
  headers      jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at   timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  seq          bigserial,
  message_id   text NOT NULL UNIQUE,
  attempts     integer NOT NULL DEFAULT 0,
  last_error   text
);
CREATE INDEX outbox_unpublished ON rental.outbox (seq) WHERE published_at IS NULL;

-- Least privilege. Rentals are never deleted; photos, reports, audit rows and job runs are append-only.
GRANT USAGE ON SCHEMA rental TO rental_svc;
GRANT SELECT, INSERT, UPDATE ON rental.rentals, rental.outbox TO rental_svc;
GRANT SELECT, INSERT ON rental.photos, rental.damage_reports, rental.idempotency_keys,
                        rental.job_runs, rental.audit_log TO rental_svc;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA rental TO rental_svc;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['rentals','photos','damage_reports','idempotency_keys','job_runs','audit_log','outbox'] LOOP
    EXECUTE format('ALTER TABLE rental.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE rental.%I FORCE ROW LEVEL SECURITY', t);
  END LOOP;
END $$;
CREATE POLICY rental_svc_all    ON rental.rentals  FOR ALL TO rental_svc USING (true) WITH CHECK (true);
CREATE POLICY rental_svc_all    ON rental.outbox   FOR ALL TO rental_svc USING (true) WITH CHECK (true);
CREATE POLICY rental_svc_read   ON rental.photos           FOR SELECT TO rental_svc USING (true);
CREATE POLICY rental_svc_append ON rental.photos           FOR INSERT TO rental_svc WITH CHECK (true);
CREATE POLICY rental_svc_read   ON rental.damage_reports   FOR SELECT TO rental_svc USING (true);
CREATE POLICY rental_svc_append ON rental.damage_reports   FOR INSERT TO rental_svc WITH CHECK (true);
CREATE POLICY rental_svc_read   ON rental.idempotency_keys FOR SELECT TO rental_svc USING (true);
CREATE POLICY rental_svc_append ON rental.idempotency_keys FOR INSERT TO rental_svc WITH CHECK (true);
CREATE POLICY rental_svc_read   ON rental.job_runs         FOR SELECT TO rental_svc USING (true);
CREATE POLICY rental_svc_append ON rental.job_runs         FOR INSERT TO rental_svc WITH CHECK (true);
CREATE POLICY rental_svc_read   ON rental.audit_log        FOR SELECT TO rental_svc USING (true);
CREATE POLICY rental_svc_append ON rental.audit_log        FOR INSERT TO rental_svc WITH CHECK (true);
