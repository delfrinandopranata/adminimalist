#!/usr/bin/env bash
# Verifies migrations on (1) a fresh database and (2) a database holding representative v1 (001-only) data.
# Usage: PGHOST=localhost PGUSER=adm PGPASSWORD=adm scripts/verify-migration-upgrade.sh
set -euo pipefail
cd "$(dirname "$0")/.."
ADMIN="postgres://${PGUSER}:${PGPASSWORD}@${PGHOST:-localhost}:${PGPORT:-5432}"
for db in adm_mig_fresh adm_mig_upgrade; do psql "$ADMIN/postgres" -qc "DROP DATABASE IF EXISTS $db" -c "CREATE DATABASE $db"; done

echo "== fresh database"
DATABASE_ADMIN_URL="$ADMIN/adm_mig_fresh" npx tsx scripts/migrate.ts
psql "$ADMIN/adm_mig_fresh" -tAc "SELECT string_agg(name, ',' ORDER BY name) FROM schema_migrations"

echo "== prior-version (001) database with data"
U="$ADMIN/adm_mig_upgrade"
psql "$U" -q -v ON_ERROR_STOP=1 -c "CREATE TABLE schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())" -f migrations/001_foundation.sql \
  -c "INSERT INTO schema_migrations(name) VALUES ('001_foundation.sql')"
psql "$U" -q -v ON_ERROR_STOP=1 <<'SQL'
INSERT INTO tenants(id, slug, name) VALUES ('11111111-1111-1111-1111-111111111111','legacy','Legacy Co');
INSERT INTO users(id, email, name, password_hash) VALUES ('22222222-2222-2222-2222-222222222222','old@legacy.test','Old','x');
INSERT INTO memberships VALUES ('11111111-1111-1111-1111-111111111111','22222222-2222-2222-2222-222222222222','{employee}');
INSERT INTO apps(id, tenant_id, slug, name, config) VALUES ('33333333-3333-3333-3333-333333333333','11111111-1111-1111-1111-111111111111','expenses','Expense Request',
 '{"fields":[{"name":"title","label":"Title","type":"text","required":true}],"list_fields":["title"],"title_field":"title","workflow":{"initial":"draft","states":["draft","submitted"],"transitions":[{"name":"submit","label":"Submit","from":["draft"],"to":"submitted","notify_roles":[]}]},"reports":[],"notification_template":"{{title}}"}');
INSERT INTO records(tenant_id, app_id, data, state, created_by)
  SELECT '11111111-1111-1111-1111-111111111111','33333333-3333-3333-3333-333333333333', jsonb_build_object('title','legacy '||g), 'submitted','22222222-2222-2222-2222-222222222222' FROM generate_series(1,500) g;
INSERT INTO jobs(tenant_id, kind, payload) VALUES ('11111111-1111-1111-1111-111111111111','notify','{}');
SQL
DATABASE_ADMIN_URL="$U" npx tsx scripts/migrate.ts
psql "$U" -tA -v ON_ERROR_STOP=1 <<'SQL'
SELECT 'records', count(*), count(*) FILTER (WHERE form_version=1) FROM records;
SELECT 'app_versions', count(*), max(version) FROM app_versions;
SELECT 'published', published_version FROM apps;
SELECT 'history', count(*) FROM workflow_events;
SELECT 'membership_status', status, count(*) FROM memberships GROUP BY status;
DO $$ BEGIN
  IF (SELECT count(*) FROM records WHERE form_version IS DISTINCT FROM 1) > 0 THEN RAISE EXCEPTION 'records not backfilled'; END IF;
  IF (SELECT count(*) FROM workflow_events) <> 500 THEN RAISE EXCEPTION 'history not backfilled'; END IF;
  IF (SELECT published_version FROM apps) <> 1 THEN RAISE EXCEPTION 'app not published'; END IF;
END $$;
SELECT 'UPGRADE OK';
SQL
echo "== re-run is a no-op"
DATABASE_ADMIN_URL="$U" npx tsx scripts/migrate.ts
for db in adm_mig_fresh adm_mig_upgrade; do psql "$ADMIN/postgres" -qc "DROP DATABASE $db"; done
