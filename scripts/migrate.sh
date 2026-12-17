#!/bin/sh
# Applies supabase/migrations/*.sql in file-name order, once each, inside a transaction.
# Uses the same bookkeeping table as the Supabase CLI, so a project can switch to `supabase db push`.
set -eu

: "${PGHOST:=db}"
: "${PGUSER:=postgres}"
: "${PGDATABASE:=postgres}"
export PGHOST PGUSER PGDATABASE

dir="${MIGRATIONS_DIR:-/migrations}"

until pg_isready -q; do
  echo "waiting for postgres..."
  sleep 1
done

# GoTrue creates its tables on start; the app schema references auth.users.
until [ "$(psql -tAc "select to_regclass('auth.users') is not null")" = "t" ]; do
  echo "waiting for auth schema..."
  sleep 1
done

psql -v ON_ERROR_STOP=1 -q <<'SQL'
create schema if not exists supabase_migrations;
create table if not exists supabase_migrations.schema_migrations (
  version text primary key,
  name text,
  statements text[]
);
SQL

for file in "$dir"/*.sql; do
  [ -e "$file" ] || continue
  base=$(basename "$file" .sql)
  version=${base%%_*}
  name=${base#*_}
  applied=$(psql -tAc "select 1 from supabase_migrations.schema_migrations where version = '$version'")
  if [ "$applied" = "1" ]; then
    echo "skip  $base"
    continue
  fi
  echo "apply $base"
  psql -v ON_ERROR_STOP=1 -q --single-transaction \
    -f "$file" \
    -c "insert into supabase_migrations.schema_migrations (version, name) values ('$version', '$name')"
done
echo "migrations done"
