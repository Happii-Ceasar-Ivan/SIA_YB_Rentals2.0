-- B4: login role for the rental service. Same rules as the other service roles: least
-- privilege, password set by db/migrate.py from RENTAL_DB_PASSWORD.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rental_svc') THEN
    CREATE ROLE rental_svc NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
  END IF;
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO rental_svc', current_database());
END $$;
