-- B2: login role for the fleet service (D-25). Same rules as 001/002: least privilege,
-- password set by db/migrate.py from FLEET_DB_PASSWORD.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fleet_svc') THEN
    CREATE ROLE fleet_svc NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
  END IF;
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO fleet_svc', current_database());
END $$;
