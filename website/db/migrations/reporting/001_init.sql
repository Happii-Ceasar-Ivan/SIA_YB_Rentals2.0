-- B5-3 (FR-RPT-001/002): reporting read model. Filled ONLY from events (RabbitMQ); it never reads
-- another service's schema. Every table is keyed so that a redelivered or out-of-order event
-- leaves the same row. No personal data: customers appear only as an opaque id and are never
-- exported.
CREATE SCHEMA IF NOT EXISTS reporting;

CREATE TABLE reporting.vehicles (
  vehicle_id    integer PRIMARY KEY,
  plate         text NOT NULL,
  vehicle_class text NOT NULL,
  branch        text NOT NULL,
  status        text NOT NULL,
  version       integer NOT NULL,                -- only a newer version replaces the row
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE reporting.bookings (
  reservation_id uuid PRIMARY KEY,
  vehicle_id     integer,
  vehicle_class  text,
  pickup_branch  text,
  return_branch  text,
  start_at       timestamptz,
  end_at         timestamptz,
  status         text NOT NULL CHECK (status IN ('PENDING','CONFIRMED','CANCELLED','EXPIRED')),
  created_at     timestamptz,                    -- booking.created
  confirmed_at   timestamptz,
  cancelled_at   timestamptz,
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX bookings_created ON reporting.bookings (created_at);

CREATE TABLE reporting.payments (
  gateway_ref    text PRIMARY KEY,               -- one payment, however many times the event arrives
  invoice_id     uuid NOT NULL,
  reservation_id uuid NOT NULL,
  kind           text NOT NULL CHECK (kind IN ('RESERVATION','RETURN')),
  amount         numeric(12,2) NOT NULL CHECK (amount >= 0),
  paid_at        timestamptz NOT NULL
);
CREATE INDEX payments_paid ON reporting.payments (paid_at);

CREATE TABLE reporting.refunds (
  refund_id      uuid PRIMARY KEY,
  invoice_id     uuid NOT NULL,
  reservation_id uuid NOT NULL,
  amount         numeric(12,2) NOT NULL CHECK (amount >= 0),
  reason         text,
  refunded_at    timestamptz NOT NULL
);
CREATE INDEX refunds_at ON reporting.refunds (refunded_at);

CREATE TABLE reporting.rentals (
  rental_id      uuid PRIMARY KEY,
  reservation_id uuid NOT NULL,
  vehicle_id     integer NOT NULL,
  pickup_branch  text,
  released_at    timestamptz,
  returned_at    timestamptz,
  overdue_at     timestamptz,
  return_branch  text,
  hours_late     integer,
  damage_severity text
);
CREATE INDEX rentals_vehicle ON reporting.rentals (vehicle_id);

-- RETURN invoices (penalties, drop-off fees): amount when issued, paid or void later.
CREATE TABLE reporting.return_invoices (
  invoice_id     uuid PRIMARY KEY,
  reservation_id uuid NOT NULL,
  amount         numeric(12,2) NOT NULL CHECK (amount >= 0),
  status         text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','PAID','VOID')),
  issued_at      timestamptz NOT NULL
);

-- Who exported what (CSV carries money and reservation ids).
CREATE TABLE reporting.audit_log (
  id          bigserial PRIMARY KEY,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  actor       text NOT NULL,
  action      text NOT NULL,
  entity      text NOT NULL,
  entity_id   text NOT NULL,
  trace_id    text,
  details     jsonb NOT NULL DEFAULT '{}'::jsonb
);

GRANT USAGE ON SCHEMA reporting TO reporting_svc;
GRANT SELECT, INSERT, UPDATE ON reporting.vehicles, reporting.bookings, reporting.payments, reporting.refunds,
      reporting.rentals, reporting.return_invoices TO reporting_svc;
GRANT SELECT, INSERT ON reporting.audit_log TO reporting_svc;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA reporting TO reporting_svc;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['vehicles','bookings','payments','refunds','rentals','return_invoices','audit_log'] LOOP
    EXECUTE format('ALTER TABLE reporting.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE reporting.%I FORCE ROW LEVEL SECURITY', t);
  END LOOP;
END $$;
CREATE POLICY reporting_svc_all    ON reporting.vehicles        FOR ALL TO reporting_svc USING (true) WITH CHECK (true);
CREATE POLICY reporting_svc_all    ON reporting.bookings        FOR ALL TO reporting_svc USING (true) WITH CHECK (true);
CREATE POLICY reporting_svc_all    ON reporting.payments        FOR ALL TO reporting_svc USING (true) WITH CHECK (true);
CREATE POLICY reporting_svc_all    ON reporting.refunds         FOR ALL TO reporting_svc USING (true) WITH CHECK (true);
CREATE POLICY reporting_svc_all    ON reporting.rentals         FOR ALL TO reporting_svc USING (true) WITH CHECK (true);
CREATE POLICY reporting_svc_all    ON reporting.return_invoices FOR ALL TO reporting_svc USING (true) WITH CHECK (true);
CREATE POLICY reporting_svc_read   ON reporting.audit_log       FOR SELECT TO reporting_svc USING (true);
CREATE POLICY reporting_svc_append ON reporting.audit_log       FOR INSERT TO reporting_svc WITH CHECK (true);
