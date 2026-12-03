-- Booking schema, from poc/db/init.sql (unchanged definitions) + audit_log/outbox (D-16).
-- IF NOT EXISTS lets the same file upgrade a database built from poc/db/init.sql.
CREATE SCHEMA IF NOT EXISTS booking;

CREATE TABLE IF NOT EXISTS booking.vehicles (
  id            serial PRIMARY KEY,
  plate         text NOT NULL UNIQUE,
  vehicle_class text NOT NULL CHECK (vehicle_class IN ('ECONOMY_SEDAN','FAMILY_SUV','PREMIUM_VAN')),
  branch        text NOT NULL,
  daily_rate    numeric(10,2) NOT NULL,
  odometer_km   integer NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS booking.reservations (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vehicle_id  integer NOT NULL REFERENCES booking.vehicles(id),
  customer_id text NOT NULL,
  start_at    timestamptz NOT NULL,
  end_at      timestamptz NOT NULL,
  status      text NOT NULL DEFAULT 'PENDING_PAYMENT'
              CHECK (status IN ('PENDING_PAYMENT','CONFIRMED','CANCELLED')),
  amount      numeric(10,2) NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (end_at > start_at),
  -- The real no-double-booking guarantee (BR1). Never drop or weaken.
  CONSTRAINT no_double_booking EXCLUDE USING gist (
    vehicle_id WITH =,
    tstzrange(start_at, end_at, '[)') WITH &&
  ) WHERE (status <> 'CANCELLED')
);

CREATE TABLE IF NOT EXISTS booking.idempotency_keys (
  key             text PRIMARY KEY,
  request_hash    text NOT NULL,
  response_status integer NOT NULL,
  response_body   jsonb NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS booking.audit_log (
  id          bigserial PRIMARY KEY,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  actor       text NOT NULL,
  action      text NOT NULL,
  entity      text NOT NULL,
  entity_id   text NOT NULL,
  trace_id    text,
  details     jsonb NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE IF NOT EXISTS booking.outbox (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  routing_key  text NOT NULL,
  payload      jsonb NOT NULL,
  headers      jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at   timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz
);
CREATE INDEX IF NOT EXISTS outbox_unpublished ON booking.outbox (created_at) WHERE published_at IS NULL;

-- Least privilege: booking_svc reads/writes only its own schema; no DELETE, TRUNCATE or DDL.
-- audit_log is append-only.
GRANT USAGE ON SCHEMA booking TO booking_svc;
GRANT SELECT, INSERT, UPDATE ON booking.vehicles, booking.reservations,
      booking.idempotency_keys, booking.outbox TO booking_svc;
GRANT SELECT, INSERT ON booking.audit_log TO booking_svc;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA booking TO booking_svc;

-- Row-level security on every table (forced, so it also applies to the table owner
-- unless it is a superuser). Only booking_svc has a policy: any other role sees no rows.
ALTER TABLE booking.vehicles         ENABLE ROW LEVEL SECURITY;
ALTER TABLE booking.vehicles         FORCE ROW LEVEL SECURITY;
ALTER TABLE booking.reservations     ENABLE ROW LEVEL SECURITY;
ALTER TABLE booking.reservations     FORCE ROW LEVEL SECURITY;
ALTER TABLE booking.idempotency_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE booking.idempotency_keys FORCE ROW LEVEL SECURITY;
ALTER TABLE booking.audit_log        ENABLE ROW LEVEL SECURITY;
ALTER TABLE booking.audit_log        FORCE ROW LEVEL SECURITY;
ALTER TABLE booking.outbox           ENABLE ROW LEVEL SECURITY;
ALTER TABLE booking.outbox           FORCE ROW LEVEL SECURITY;

CREATE POLICY booking_svc_all ON booking.vehicles         FOR ALL TO booking_svc USING (true) WITH CHECK (true);
CREATE POLICY booking_svc_all ON booking.reservations     FOR ALL TO booking_svc USING (true) WITH CHECK (true);
CREATE POLICY booking_svc_all ON booking.idempotency_keys FOR ALL TO booking_svc USING (true) WITH CHECK (true);
CREATE POLICY booking_svc_all ON booking.outbox           FOR ALL TO booking_svc USING (true) WITH CHECK (true);
CREATE POLICY booking_svc_read   ON booking.audit_log FOR SELECT TO booking_svc USING (true);
CREATE POLICY booking_svc_append ON booking.audit_log FOR INSERT TO booking_svc WITH CHECK (true);

-- Customer scoping (used from B1, when auth exists): when the service sets
-- `app.customer_id` for a request, that transaction sees and writes only that
-- customer's reservations. Unset = service-internal work (consumers, availability).
-- Constraints such as no_double_booking are NOT filtered by RLS, so the guard still
-- sees every reservation.
CREATE POLICY reservations_customer_scope ON booking.reservations AS RESTRICTIVE
  FOR ALL TO booking_svc
  USING (coalesce(current_setting('app.customer_id', true), '') = ''
         OR customer_id = current_setting('app.customer_id', true))
  WITH CHECK (coalesce(current_setting('app.customer_id', true), '') = ''
              OR customer_id = current_setting('app.customer_id', true));
