-- B6: the STAFF_CHANGED_ALERT template (email to every active owner_admin when an it_admin changes a staff account).
ALTER TABLE notification.emails DROP CONSTRAINT emails_template_check;
ALTER TABLE notification.emails ADD CONSTRAINT emails_template_check CHECK (template IN
  ('BOOKING_CONFIRMED','PAYMENT_RECEIVED','PICKUP_REMINDER','OVERDUE','RETURN_RECEIPT',
   'RETURN_CHARGES_PAID','MAINTENANCE_WARNING','MAINTENANCE_DUE','DAMAGE_REPORTED','RETURN_REMINDER',
   'STAFF_CHANGED_ALERT'));
