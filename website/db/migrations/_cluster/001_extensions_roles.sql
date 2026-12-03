-- Database-wide setup. Runs first (folder `_cluster`).
-- Service login roles: one per service, least privilege. Passwords are NOT set here:
-- db/migrate.py sets them from the environment (.env) after the migrations run.
CREATE EXTENSION IF NOT EXISTS btree_gist;

DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['booking_svc', 'billing_svc', 'notification_svc'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('CREATE ROLE %I NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS', r);
    END IF;
  END LOOP;
END $$;

-- Nobody but the owner may create objects in public or connect by default.
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
DO $$
BEGIN
  EXECUTE format('REVOKE ALL ON DATABASE %I FROM PUBLIC', current_database());
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO booking_svc, billing_svc, notification_svc', current_database());
END $$;
