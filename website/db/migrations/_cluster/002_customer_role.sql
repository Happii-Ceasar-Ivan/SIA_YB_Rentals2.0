-- B1: login role for the customer service (same rules as 001: least privilege,
-- password set by db/migrate.py from CUSTOMER_DB_PASSWORD).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'customer_svc') THEN
    CREATE ROLE customer_svc NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
  END IF;
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO customer_svc', current_database());
END $$;
