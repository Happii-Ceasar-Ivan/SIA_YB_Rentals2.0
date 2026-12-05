-- B5 review fixes. (1) A refund only reduces revenue when its payment was counted: keep the payment reference
-- the refund belongs to. (6) A void can arrive before the return event: remember voided invoices.
ALTER TABLE reporting.refunds ADD COLUMN payment_gateway_ref text;
CREATE TABLE reporting.voided_invoices (
  invoice_id uuid PRIMARY KEY,
  voided_at  timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT ON reporting.voided_invoices TO reporting_svc;
ALTER TABLE reporting.voided_invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE reporting.voided_invoices FORCE ROW LEVEL SECURITY;
CREATE POLICY reporting_svc_read   ON reporting.voided_invoices FOR SELECT TO reporting_svc USING (true);
CREATE POLICY reporting_svc_append ON reporting.voided_invoices FOR INSERT TO reporting_svc WITH CHECK (true);
