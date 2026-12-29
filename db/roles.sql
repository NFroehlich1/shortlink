-- Run as the database administrator before Flyway, on new and existing volumes.
BEGIN;
SET LOCAL search_path = pg_catalog, pg_temp;

DO $create_missing_roles$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'shortener_migrator') THEN
        CREATE ROLE shortener_migrator LOGIN;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'shortener_app') THEN
        CREATE ROLE shortener_app LOGIN;
    END IF;
END
$create_missing_roles$;

-- Never reactivate a disabled account or silently accept privileges from another role.
DO $check_existing_roles$
DECLARE
    account record;
BEGIN
    FOR account IN
        SELECT oid, rolname, rolcanlogin
        FROM pg_roles
        WHERE rolname IN ('shortener_migrator', 'shortener_app')
    LOOP
        IF NOT account.rolcanlogin THEN
            RAISE EXCEPTION 'Login is disabled for %. Review the account before running setup.', account.rolname;
        END IF;

        IF EXISTS (SELECT 1 FROM pg_auth_members WHERE member = account.oid) THEN
            RAISE EXCEPTION '% must not be a member of other database roles.', account.rolname;
        END IF;
    END LOOP;
END
$check_existing_roles$;

ALTER ROLE shortener_migrator
    NOSUPERUSER
    NOCREATEDB
    NOCREATEROLE
    NOREPLICATION
    NOBYPASSRLS;

ALTER ROLE shortener_app
    NOSUPERUSER
    NOCREATEDB
    NOCREATEROLE
    NOREPLICATION
    NOBYPASSRLS;

-- Only Flyway creates application objects. Migrations grant access to their columns.
REVOKE CREATE ON SCHEMA public FROM PUBLIC, shortener_app;
GRANT USAGE, CREATE ON SCHEMA public TO shortener_migrator;
GRANT USAGE ON SCHEMA public TO shortener_app;

DO $check_schema_access$
BEGIN
    IF NOT has_database_privilege('shortener_app', current_database(), 'CONNECT')
       OR NOT has_database_privilege('shortener_migrator', current_database(), 'CONNECT') THEN
        RAISE EXCEPTION 'Both Shortlink roles need CONNECT on database %.', current_database();
    END IF;

    IF has_database_privilege('shortener_app', current_database(), 'CREATE')
       OR has_schema_privilege('shortener_app', 'public', 'CREATE') THEN
        RAISE EXCEPTION 'shortener_app must not be able to create schemas or objects in public.';
    END IF;
END
$check_schema_access$;

-- Only the original installation had these two admin-owned tables and no users table.
DO $upgrade_original_installation$
BEGIN
    IF to_regclass('public.users') IS NULL AND (
        SELECT count(*) = 2 FROM pg_tables
        WHERE schemaname = 'public' AND tableowner = current_user
          AND tablename IN ('short_links', 'flyway_schema_history')
    ) THEN
        ALTER TABLE public.short_links OWNER TO shortener_migrator;
        ALTER TABLE public.flyway_schema_history OWNER TO shortener_migrator;
    END IF;
END
$upgrade_original_installation$;

-- A new database has no tables yet. Check any that already exist before changing passwords.
DO $check_existing_tables$
DECLARE
    existing_table record;
BEGIN
    FOR existing_table IN
        SELECT tablename, tableowner FROM pg_tables
        WHERE schemaname = 'public'
          AND tablename IN ('short_links', 'users', 'flyway_schema_history')
    LOOP
        IF existing_table.tableowner <> 'shortener_migrator' THEN
            RAISE EXCEPTION 'Expected shortener_migrator to own public.%, found %.',
                existing_table.tablename, existing_table.tableowner;
        END IF;
    END LOOP;

    IF EXISTS (SELECT 1 FROM pg_class WHERE relowner = 'shortener_app'::regrole) THEN
        RAISE EXCEPTION 'shortener_app must not own database relations.';
    END IF;
END
$check_existing_tables$;

COMMIT;
