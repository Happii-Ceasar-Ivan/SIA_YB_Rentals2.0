-- B3 review fix: a second payment for an already PAID invoice, or a payment whose amount
-- does not match the invoice, is refunded automatically (D-31: money is never held).
ALTER TABLE billing.refunds DROP CONSTRAINT IF EXISTS refunds_reason_check;
ALTER TABLE billing.refunds ADD CONSTRAINT refunds_reason_check
  CHECK (reason IN ('CANCELLED','HOLD_EXPIRED','INVOICE_VOID','DUPLICATE_PAYMENT','AMOUNT_MISMATCH'));
