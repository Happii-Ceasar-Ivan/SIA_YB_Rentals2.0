-- B1-4: invoices know their owner and branch so billing can authorise reads.
-- Booking passes both when it creates the invoice. Rows from before B1 stay NULL
-- (visible to staff/internal work only, never to a scoped customer).
ALTER TABLE billing.invoices ADD COLUMN IF NOT EXISTS customer_id text;
ALTER TABLE billing.invoices ADD COLUMN IF NOT EXISTS branch text;

-- Same pattern as booking.reservations: `SET LOCAL app.customer_id` limits the
-- transaction to that customer's invoices; unset = staff or service-internal work.
CREATE POLICY invoices_customer_scope ON billing.invoices AS RESTRICTIVE
  FOR ALL TO billing_svc
  USING (coalesce(current_setting('app.customer_id', true), '') = ''
         OR customer_id = current_setting('app.customer_id', true))
  WITH CHECK (coalesce(current_setting('app.customer_id', true), '') = ''
              OR customer_id = current_setting('app.customer_id', true));
