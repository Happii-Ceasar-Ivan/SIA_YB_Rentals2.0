-- B3 (FR-PAY-001/005/006, D-31): invoice lines (server-computed), refunds, invoice
-- statuses VOID/REFUNDED. Lines and refunds are written only by billing; lines are
-- append-only (a waiver is a new negative WAIVER line, never an edit).
ALTER TABLE billing.invoices DROP CONSTRAINT IF EXISTS invoices_status_check;
ALTER TABLE billing.invoices ADD CONSTRAINT invoices_status_check
  CHECK (status IN ('PENDING','PAID','VOID','REFUNDED'));
ALTER TABLE billing.invoices ADD COLUMN IF NOT EXISTS voided_at timestamptz;
ALTER TABLE billing.invoices ADD COLUMN IF NOT EXISTS void_reason text;

CREATE TABLE IF NOT EXISTS billing.invoice_lines (
  id             bigserial PRIMARY KEY,
  invoice_id     uuid NOT NULL REFERENCES billing.invoices(id),
  code           text NOT NULL CHECK (code IN ('RENTAL','DROPOFF','PENALTY','WAIVER')),
  quantity       integer NOT NULL DEFAULT 1 CHECK (quantity > 0),
  unit_amount    numeric(10,2),
  amount         numeric(10,2),          -- NULL = amount not set yet (BR8 drop-off): not charged
  details        jsonb NOT NULL DEFAULT '{}'::jsonb,
  waives_line_id bigint REFERENCES billing.invoice_lines(id),
  created_by     text NOT NULL DEFAULT 'system',
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT invoice_lines_waiver_target CHECK ((code = 'WAIVER') = (waives_line_id IS NOT NULL)),
  CONSTRAINT invoice_lines_amount_sign CHECK (
    (code = 'WAIVER' AND amount < 0) OR (code <> 'WAIVER' AND (amount IS NULL OR amount >= 0)))
);
CREATE INDEX IF NOT EXISTS invoice_lines_invoice ON billing.invoice_lines (invoice_id);
-- A fee line can be waived once.
CREATE UNIQUE INDEX IF NOT EXISTS invoice_lines_one_waiver ON billing.invoice_lines (waives_line_id)
  WHERE waives_line_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS billing.refunds (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id          uuid NOT NULL REFERENCES billing.invoices(id),
  -- One refund per payment: a redelivered cancel event can never refund twice.
  payment_gateway_ref text NOT NULL UNIQUE REFERENCES billing.payments(gateway_ref),
  amount              numeric(10,2) NOT NULL CHECK (amount > 0),
  reason              text NOT NULL CHECK (reason IN ('CANCELLED','HOLD_EXPIRED','INVOICE_VOID')),
  status              text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','REFUNDED')),
  refund_ref          text UNIQUE,         -- the gateway's refund reference
  attempts            integer NOT NULL DEFAULT 0,
  last_attempt_at     timestamptz,
  requested_at        timestamptz NOT NULL DEFAULT now(),
  completed_at        timestamptz,
  CONSTRAINT refunds_done_has_ref CHECK ((status = 'REFUNDED') = (refund_ref IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS refunds_pending ON billing.refunds (requested_at) WHERE status = 'PENDING';

GRANT SELECT, INSERT ON billing.invoice_lines TO billing_svc;
GRANT SELECT, INSERT, UPDATE ON billing.refunds TO billing_svc;
GRANT USAGE, SELECT ON SEQUENCE billing.invoice_lines_id_seq TO billing_svc;

ALTER TABLE billing.invoice_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing.invoice_lines FORCE ROW LEVEL SECURITY;
ALTER TABLE billing.refunds       ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing.refunds       FORCE ROW LEVEL SECURITY;
CREATE POLICY billing_svc_read   ON billing.invoice_lines FOR SELECT TO billing_svc USING (true);
CREATE POLICY billing_svc_append ON billing.invoice_lines FOR INSERT TO billing_svc WITH CHECK (true);
CREATE POLICY billing_svc_all    ON billing.refunds       FOR ALL    TO billing_svc USING (true) WITH CHECK (true);
