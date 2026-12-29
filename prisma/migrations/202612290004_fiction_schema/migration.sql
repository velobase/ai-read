-- The migrator owns the application database. The Pi writer needs DDL only in its own schema.
BEGIN;
CREATE SCHEMA IF NOT EXISTS leaf_fiction;
DO $$
BEGIN
    IF current_database() = 'leafread' AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'leafread_app') THEN
        GRANT USAGE, CREATE ON SCHEMA leaf_fiction TO leafread_app;
    END IF;
END;
$$;
COMMIT;
