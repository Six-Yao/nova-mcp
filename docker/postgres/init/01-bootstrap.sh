#!/bin/sh
# Runs exactly once, on an empty PostgreSQL data directory, as the official
# image's bootstrap superuser. The SQL file creates the application roles, the
# nova_mcp database, both schemas and default privileges; it does not create
# tables (the migration job owns DDL).
set -eu

: "${POSTGRES_USER:?POSTGRES_USER is required}"
: "${NOVA_MIGRATOR_DB_PASSWORD:?NOVA_MIGRATOR_DB_PASSWORD is required}"
: "${NOVA_APP_DB_PASSWORD:?NOVA_APP_DB_PASSWORD is required}"
: "${NOVA_READONLY_DB_PASSWORD:?NOVA_READONLY_DB_PASSWORD is required}"

psql \
  --username "$POSTGRES_USER" \
  --dbname postgres \
  --set ON_ERROR_STOP=1 \
  --set db_name=nova_mcp \
  --set migrator_password="$NOVA_MIGRATOR_DB_PASSWORD" \
  --set gateway_password="$NOVA_APP_DB_PASSWORD" \
  --set readonly_password="$NOVA_READONLY_DB_PASSWORD" \
  --file /opt/nova/bootstrap.sql
