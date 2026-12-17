-- Local development only, never on a shared server. Creates the analytics roles when they are
-- missing, sets the well-known password "analytics" on all three and lets the migrator create
-- the schema. On staging and production an administrator makes the roles
-- (ISS-2913). compose.yaml runs it when the database starts on an empty volume; else run it once
-- as analytics_admin:
--   psql "postgresql://analytics_admin:analytics@localhost:5433/analytics" -f analytics-db/local-roles.sql

DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['analytics_migrator', 'analytics_writer', 'analytics_reader'] LOOP
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('CREATE ROLE %I', r);
    END IF;
    EXECUTE format('ALTER ROLE %I LOGIN PASSWORD %L', r, 'analytics');
  END LOOP;
END $$;

GRANT CREATE ON DATABASE analytics TO analytics_migrator;
-- dbmate keeps its schema_migrations table in public: it needs USAGE and CREATE there (CREATE is
-- not granted by default since PostgreSQL 15, and some setups revoke USAGE from PUBLIC too).
GRANT USAGE, CREATE ON SCHEMA public TO analytics_migrator;
-- The admin runs the schema test as each role.
GRANT analytics_migrator, analytics_writer, analytics_reader TO analytics_admin;
