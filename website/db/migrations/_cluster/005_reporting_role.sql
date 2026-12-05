-- B5: login role for the reporting service (read model fed only by events). Same rules as the
-- other service roles; password set by db/migrate.py from REPORTING_DB_PASSWORD.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'reporting_svc') THEN
    CREATE ROLE reporting_svc NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
  END IF;
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO reporting_svc', current_database());
END $$;
