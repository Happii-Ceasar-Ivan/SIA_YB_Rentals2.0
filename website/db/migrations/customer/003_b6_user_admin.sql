-- B6-6 (FR-ADM-001): staff user management by the it_admin.
-- token_version: bumped when a staff account is disabled, changes role/branch or gets a reset; the access
--   token carries it as claim `tv`, the gateway refuses a lower value (closes the 15-minute window).
-- created_by: the it_admin who created the account (NULL for the CLI bootstrap).
-- profiles.mobile_enc: staff created through the API have no mobile (sign-up still requires one).
ALTER TABLE customer.users ADD COLUMN IF NOT EXISTS token_version integer NOT NULL DEFAULT 0;
ALTER TABLE customer.users ADD COLUMN IF NOT EXISTS last_login_at timestamptz;
ALTER TABLE customer.users ADD COLUMN IF NOT EXISTS created_by uuid REFERENCES customer.users(id);
ALTER TABLE customer.profiles ALTER COLUMN mobile_enc DROP NOT NULL;
CREATE INDEX IF NOT EXISTS users_role_status ON customer.users (role, status);
