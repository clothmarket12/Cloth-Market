-- Dev-only setup: app role + database (run as the postgres superuser).
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'clothmarket') THEN
    CREATE ROLE clothmarket LOGIN PASSWORD 'clothmarket_dev';
  END IF;
END
$$;

SELECT 'CREATE DATABASE clothmarket OWNER clothmarket'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'clothmarket')\gexec
