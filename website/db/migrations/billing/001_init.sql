-- Billing schema, from poc/db/init.sql (unchanged definitions) + audit_log/outbox (D-16).
CREATE SCHEMA IF NOT EXISTS billing;

CREATE TABLE IF NOT EXISTS billing.invoices (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reservation_id uuid NOT NULL UNIQUE,
  amount         numeric(10,2) NOT NULL,
  status         text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','PAID')),
  created_at     timestamptz NOT NULL DEFAULT now(),
  paid_at        timestamptz
);

CREATE TABLE IF NOT EXISTS billing.payments (
  id          serial PRIMARY KEY,
  invoice_id  uuid NOT NULL REFERENCES billing.invoices(id),
  gateway_ref text NOT NULL UNIQUE,   -- webhook idempotency (BR5). Never drop.
  amount      numeric(10,2) NOT NULL,
  provider    text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS billing.audit_log (
  id          bigserial PRIMARY KEY,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  actor       text NOT NULL,
  action      text NOT NULL,
  entity      text NOT NULL,
  entity_id   text NOT NULL,
  trace_id    text,
  details     jsonb NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE IF NOT EXISTS billing.outbox (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  routing_key  text NOT NULL,
  payload      jsonb NOT NULL,
  headers      jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at   timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz
);
CREATE INDEX IF NOT EXISTS outbox_unpublished ON billing.outbox (created_at) WHERE published_at IS NULL;

-- Least privilege; payments are never updated or deleted, audit_log is append-only.
GRANT USAGE ON SCHEMA billing TO billing_svc;
GRANT SELECT, INSERT, UPDATE ON billing.invoices, billing.outbox TO billing_svc;
GRANT SELECT, INSERT ON billing.payments, billing.audit_log TO billing_svc;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA billing TO billing_svc;

ALTER TABLE billing.invoices  ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing.invoices  FORCE ROW LEVEL SECURITY;
ALTER TABLE billing.payments  ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing.payments  FORCE ROW LEVEL SECURITY;
ALTER TABLE billing.audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing.audit_log FORCE ROW LEVEL SECURITY;
ALTER TABLE billing.outbox    ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing.outbox    FORCE ROW LEVEL SECURITY;

CREATE POLICY billing_svc_all ON billing.invoices FOR ALL TO billing_svc USING (true) WITH CHECK (true);
CREATE POLICY billing_svc_all ON billing.outbox   FOR ALL TO billing_svc USING (true) WITH CHECK (true);
CREATE POLICY billing_svc_read   ON billing.payments  FOR SELECT TO billing_svc USING (true);
CREATE POLICY billing_svc_append ON billing.payments  FOR INSERT TO billing_svc WITH CHECK (true);
CREATE POLICY billing_svc_read   ON billing.audit_log FOR SELECT TO billing_svc USING (true);
CREATE POLICY billing_svc_append ON billing.audit_log FOR INSERT TO billing_svc WITH CHECK (true);
