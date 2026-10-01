-- Grants for the application role (migration 001 ran as postgres).
GRANT USAGE ON SCHEMA public TO clothmarket;
GRANT ALL ON ALL TABLES IN SCHEMA public TO clothmarket;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO clothmarket;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES TO clothmarket;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON SEQUENCES TO clothmarket;
