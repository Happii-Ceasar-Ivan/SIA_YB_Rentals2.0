-- B5 (FR-NOTIF-001/002): one row per email that must go out. The row is claimed (PENDING) before
-- the SMTP send and marked SENT after it, so a redelivered event never sends a second mail.
-- No address is stored here: `recipient_ref` is a customer id or a role name.
CREATE TABLE notification.emails (
  id           bigserial PRIMARY KEY,
  message_id   text NOT NULL,
  template     text NOT NULL CHECK (template IN
                 ('BOOKING_CONFIRMED','PAYMENT_RECEIVED','PICKUP_REMINDER','OVERDUE','RETURN_RECEIPT',
                  'RETURN_CHARGES_PAID','MAINTENANCE_WARNING','MAINTENANCE_DUE','DAMAGE_REPORTED')),
  recipient_ref text NOT NULL,
  status       text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','SENT')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  sent_at      timestamptz,
  UNIQUE (message_id, template, recipient_ref),
  CHECK ((status = 'SENT') = (sent_at IS NOT NULL))
);
GRANT SELECT, INSERT, UPDATE ON notification.emails TO notification_svc;
GRANT USAGE, SELECT ON SEQUENCE notification.emails_id_seq TO notification_svc;
ALTER TABLE notification.emails ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification.emails FORCE ROW LEVEL SECURITY;
CREATE POLICY notification_svc_all ON notification.emails FOR ALL TO notification_svc USING (true) WITH CHECK (true);
