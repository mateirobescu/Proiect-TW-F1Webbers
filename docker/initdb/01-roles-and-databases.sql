-- Roles (architecture.md §3.3)
--   app_owner   : runs migrations, owns all objects. CREATEDB lets tests clone databases.
--   app_runtime : used by the API. DML only; the audit table will further REVOKE
--                 UPDATE/DELETE from it in a migration.
-- Passwords are local-development defaults, mirrored in .env.example.
CREATE ROLE app_owner LOGIN PASSWORD 'app_owner_dev' CREATEDB;
CREATE ROLE app_runtime LOGIN PASSWORD 'app_runtime_dev';

CREATE DATABASE tickets_dev OWNER app_owner;
CREATE DATABASE tickets_test OWNER app_owner;

\connect tickets_dev
GRANT USAGE ON SCHEMA public TO app_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE app_owner IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE app_owner IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO app_runtime;

\connect tickets_test
GRANT USAGE ON SCHEMA public TO app_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE app_owner IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE app_owner IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO app_runtime;
