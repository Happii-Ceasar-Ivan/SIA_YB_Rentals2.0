-- Notification schema, from poc/db/init.sql (unchanged definitions) + audit_log/outbox (D-16).
CREATE SCHEMA IF NOT EXISTS notification;

CREATE TABLE IF NOT EXISTS notification.deliveries (
  id           serial PRIMARY KEY,
  message_id   text NOT NULL UNIQUE,
  routing_key  text NOT NULL,
  payload      jsonb NOT NULL,
  delivered_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS notification.failures (
  id          serial PRIMARY KEY,
  message_id  text NOT NULL,
  routing_key text NOT NULL,
  attempt     integer NOT NULL,
  error       text NOT NULL,
  failed_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS notification.audit_log (
  id          bigserial PRIMARY KEY,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  actor       text NOT NULL,
  action      text NOT NULL,
  entity      text NOT NULL,
  entity_id   text NOT NULL,
  trace_id    text,
  details     jsonb NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE IF NOT EXISTS notification.outbox (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  routing_key  text NOT NULL,
  payload      jsonb NOT NULL,
  headers      jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at   timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz
);
CREATE INDEX IF NOT EXISTS outbox_unpublished ON notification.outbox (created_at) WHERE published_at IS NULL;

-- Least privilege: deliveries/failures/audit_log are append-only for the service.
GRANT USAGE ON SCHEMA notification TO notification_svc;
GRANT SELECT, INSERT ON notification.deliveries, notification.failures, notification.audit_log TO notification_svc;
GRANT SELECT, INSERT, UPDATE ON notification.outbox TO notification_svc;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA notification TO notification_svc;

ALTER TABLE notification.deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification.deliveries FORCE ROW LEVEL SECURITY;
ALTER TABLE notification.failures   ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification.failures   FORCE ROW LEVEL SECURITY;
ALTER TABLE notification.audit_log  ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification.audit_log  FORCE ROW LEVEL SECURITY;
ALTER TABLE notification.outbox     ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification.outbox     FORCE ROW LEVEL SECURITY;

CREATE POLICY notification_svc_read   ON notification.deliveries FOR SELECT TO notification_svc USING (true);
CREATE POLICY notification_svc_append ON notification.deliveries FOR INSERT TO notification_svc WITH CHECK (true);
CREATE POLICY notification_svc_read   ON notification.failures   FOR SELECT TO notification_svc USING (true);
CREATE POLICY notification_svc_append ON notification.failures   FOR INSERT TO notification_svc WITH CHECK (true);
CREATE POLICY notification_svc_read   ON notification.audit_log  FOR SELECT TO notification_svc USING (true);
CREATE POLICY notification_svc_append ON notification.audit_log  FOR INSERT TO notification_svc WITH CHECK (true);
CREATE POLICY notification_svc_all    ON notification.outbox     FOR ALL TO notification_svc USING (true) WITH CHECK (true);
