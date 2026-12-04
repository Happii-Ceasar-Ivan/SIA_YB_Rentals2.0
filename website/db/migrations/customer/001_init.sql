-- B1 customer schema: users, profiles, licences, consents, refresh tokens, password
-- resets + audit_log/outbox (D-16). Personal data (RA 10173) is encrypted in the
-- service with AES-256-GCM before it reaches the DB: *_enc columns hold
-- nonce || ciphertext, key_id says which key encrypted them (rotation).
CREATE SCHEMA IF NOT EXISTS customer;

CREATE TABLE IF NOT EXISTS customer.users (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email           text NOT NULL CHECK (email = lower(email) AND length(email) <= 254),
  password_hash   text NOT NULL,                          -- argon2id PHC string
  role            text NOT NULL DEFAULT 'customer'
                  CHECK (role IN ('customer','branch_staff','fleet_admin','owner_admin','it_admin')),
  branch          text,                                   -- branch_staff only
  status          text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','DISABLED')),
  mfa_secret_enc  bytea,                                  -- TOTP secret, encrypted
  mfa_key_id      smallint,
  mfa_enabled     boolean NOT NULL DEFAULT false,
  mfa_last_step   bigint,                                 -- last accepted TOTP step (no replay)
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CHECK ((role = 'branch_staff') = (branch IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS users_email_key ON customer.users (email);

CREATE TABLE IF NOT EXISTS customer.profiles (
  user_id      uuid PRIMARY KEY REFERENCES customer.users(id),
  full_name    text NOT NULL CHECK (length(full_name) BETWEEN 1 AND 100),
  mobile_enc   bytea NOT NULL,
  address_enc  bytea,
  key_id       smallint NOT NULL,
  updated_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS customer.licences (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES customer.users(id),
  number_enc   bytea NOT NULL,
  number_bidx  bytea NOT NULL,                            -- HMAC-SHA256 blind index
  key_id       smallint NOT NULL,
  expiry       date NOT NULL,
  image_key    text NOT NULL,                             -- private MinIO object key
  status       text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','VERIFIED','REJECTED')),
  reason       text,
  verified_by  uuid REFERENCES customer.users(id),
  verified_at  timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'REJECTED' OR reason IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS licences_user ON customer.licences (user_id);
-- One active (pending or verified) licence per licence number.
CREATE UNIQUE INDEX IF NOT EXISTS licences_active_number
  ON customer.licences (number_bidx) WHERE status IN ('PENDING','VERIFIED');

-- Data Privacy Act consent record (append-only).
CREATE TABLE IF NOT EXISTS customer.consents (
  id              bigserial PRIMARY KEY,
  user_id         uuid NOT NULL REFERENCES customer.users(id),
  purpose         text NOT NULL,
  notice_version  text NOT NULL,
  granted         boolean NOT NULL,
  recorded_at     timestamptz NOT NULL DEFAULT now()
);

-- Opaque refresh tokens, stored as SHA-256. One family per login; reuse of a used
-- token revokes the whole family.
CREATE TABLE IF NOT EXISTS customer.refresh_tokens (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  family_id   uuid NOT NULL,
  user_id     uuid NOT NULL REFERENCES customer.users(id),
  token_hash  bytea NOT NULL UNIQUE,
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz,
  revoked_at  timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS refresh_tokens_family ON customer.refresh_tokens (family_id);
CREATE INDEX IF NOT EXISTS refresh_tokens_user ON customer.refresh_tokens (user_id);

CREATE TABLE IF NOT EXISTS customer.password_resets (
  token_hash  bytea PRIMARY KEY,
  user_id     uuid NOT NULL REFERENCES customer.users(id),
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS customer.audit_log (
  id          bigserial PRIMARY KEY,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  actor       text NOT NULL,
  action      text NOT NULL,
  entity      text NOT NULL,
  entity_id   text NOT NULL,
  trace_id    text,
  details     jsonb NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE IF NOT EXISTS customer.outbox (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  routing_key  text NOT NULL,
  payload      jsonb NOT NULL,
  headers      jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at   timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz
);
CREATE INDEX IF NOT EXISTS outbox_unpublished ON customer.outbox (created_at) WHERE published_at IS NULL;

-- Least privilege: no DELETE/TRUNCATE/DDL; consents and audit_log are append-only.
GRANT USAGE ON SCHEMA customer TO customer_svc;
GRANT SELECT, INSERT, UPDATE ON customer.users, customer.profiles, customer.licences,
  customer.refresh_tokens, customer.password_resets, customer.outbox TO customer_svc;
GRANT SELECT, INSERT ON customer.consents, customer.audit_log TO customer_svc;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA customer TO customer_svc;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['users','profiles','licences','refresh_tokens','password_resets','outbox'] LOOP
    EXECUTE format('ALTER TABLE customer.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE customer.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY customer_svc_all ON customer.%I FOR ALL TO customer_svc USING (true) WITH CHECK (true)', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['consents','audit_log'] LOOP
    EXECUTE format('ALTER TABLE customer.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE customer.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY customer_svc_read ON customer.%I FOR SELECT TO customer_svc USING (true)', t);
    EXECUTE format('CREATE POLICY customer_svc_append ON customer.%I FOR INSERT TO customer_svc WITH CHECK (true)', t);
  END LOOP;
END $$;

-- Customer scoping (same pattern as booking.reservations): when the service sets
-- `app.customer_id` for a request, it sees and writes only that customer's
-- profile and licences. Unset = staff or service-internal work.
CREATE POLICY profiles_customer_scope ON customer.profiles AS RESTRICTIVE FOR ALL TO customer_svc
  USING (coalesce(current_setting('app.customer_id', true), '') = ''
         OR user_id::text = current_setting('app.customer_id', true))
  WITH CHECK (coalesce(current_setting('app.customer_id', true), '') = ''
              OR user_id::text = current_setting('app.customer_id', true));
CREATE POLICY licences_customer_scope ON customer.licences AS RESTRICTIVE FOR ALL TO customer_svc
  USING (coalesce(current_setting('app.customer_id', true), '') = ''
         OR user_id::text = current_setting('app.customer_id', true))
  WITH CHECK (coalesce(current_setting('app.customer_id', true), '') = ''
              OR user_id::text = current_setting('app.customer_id', true));
