#!/bin/sh
set -eu
restore_file=''
if [ "$#" -gt 0 ]; then
    if [ "$#" -ne 2 ] || [ "$1" != '--restore' ]; then
        echo 'Usage: ./setup-local.sh [--restore trusted.dump]' >&2
        exit 1
    fi
    if [ ! -f "$2" ] || [ ! -s "$2" ]; then
        echo 'Expected a nonempty local pg_dump archive.' >&2
        exit 1
    fi
    # Resolve relative paths before entering the project directory.
    case "$2" in
        /*) restore_file=$2 ;;
        *)  restore_file=$PWD/$2 ;;
    esac
fi
cd "$(dirname "$0")"
umask 077
mkdir -p .secrets/config
chmod 700 .secrets .secrets/config

for file in .secrets/db-admin .secrets/config/spring.datasource.password \
            .secrets/config/spring.flyway.password; do
    if [ ! -f "$file" ]; then
        secret=$(openssl rand -hex 32)
        printf '%s' "$secret" > "$file"
    fi
    chmod 600 "$file"
    if [ "$(wc -c < "$file")" -ne 64 ] || ! grep -Eq '^[a-f0-9]{64}$' "$file"; then
        echo "Invalid secret file $file" >&2
        exit 1
    fi
done

upgrade_guide='See "Update the database container" in docs/development.md.'
project=$(docker compose config --format json | python3 -c 'import json,sys; print(json.load(sys.stdin)["name"])')
legacy_volume=$(docker volume ls -q --filter "label=com.docker.compose.project=$project" \
    --filter "label=com.docker.compose.volume=pgdata")

bootstrap_password=$(openssl rand -hex 32)
POSTGRES_BOOTSTRAP_PASSWORD="$bootstrap_password" docker compose up -d --no-recreate --wait --wait-timeout 60 db
unset bootstrap_password

# --no-recreate preserves running work, including containers from an earlier setup.
expected_image=$(docker compose config --images db)
database_container=$(docker compose ps -q db)
running_image=$(docker inspect --format '{{.Config.Image}}' "$database_container")
if [ "$running_image" != "$expected_image" ]; then
    echo "The database uses an older image. $upgrade_guide" >&2
    exit 1
fi

run_as_database_admin() {
    docker compose exec -T db psql -X -v ON_ERROR_STOP=1 -U shortener -d shortener "$@"
}

if [ -n "$legacy_volume" ] || [ -n "$restore_file" ]; then
    empty=$(run_as_database_admin -Atc "SELECT NOT EXISTS (SELECT FROM pg_tables WHERE schemaname = 'public')")
    if [ "$empty" = t ] && [ -z "$restore_file" ]; then
        echo "Found the old pgdata volume. Restore a trusted backup before continuing. $upgrade_guide" >&2
        exit 1
    fi
    if [ "$empty" != t ] && [ -n "$restore_file" ]; then
        echo 'Refusing to restore into a nonempty database.' >&2
        exit 1
    fi
fi

run_as_database_admin < db/roles.sql
if [ -n "$restore_file" ]; then
    docker compose exec -T db pg_restore --single-transaction --exit-on-error -U shortener -d shortener < "$restore_file"
    # Check restored ownership and privileges before giving the application access.
    run_as_database_admin < db/roles.sql
fi

# psql reads both password prompts from stdin. No passwords in arguments or SQL files.
set_role_password() {
    role_name=$1
    password_file=$2
    { cat "$password_file"; printf '\n'; cat "$password_file"; printf '\n'; } |
        run_as_database_admin -c "\\password $role_name"
}
set_role_password shortener_migrator .secrets/config/spring.flyway.password
set_role_password shortener_app .secrets/config/spring.datasource.password
set_role_password shortener .secrets/db-admin
echo 'Database roles ready. Configure Google sign-in with setup-google.py.'
