#!/bin/sh
# The two database roles of architecture.md §3.3, with passwords from the environment.
set -eu
psql -v ON_ERROR_STOP=1 -U postgres \
  -v owner="$OWNER_DB_PASSWORD" -v runtime="$RUNTIME_DB_PASSWORD" <<'SQL'
CREATE ROLE app_owner LOGIN PASSWORD :'owner';
CREATE ROLE app_runtime LOGIN PASSWORD :'runtime';
CREATE DATABASE tickets OWNER app_owner;
\connect tickets
GRANT USAGE ON SCHEMA public TO app_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE app_owner IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE app_owner IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO app_runtime;
SQL
