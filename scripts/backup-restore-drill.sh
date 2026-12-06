#!/usr/bin/env bash
# Disposable backup/restore drill: dump a database, restore into a scratch database, compare row counts,
# then demonstrate forward recovery by re-running migrations on the restored copy.
# Usage: PGHOST=localhost PGUSER=adm PGPASSWORD=adm SOURCE_DB=adminimalist scripts/backup-restore-drill.sh
set -euo pipefail
cd "$(dirname "$0")/.."
ADMIN="postgres://${PGUSER}:${PGPASSWORD}@${PGHOST:-localhost}:${PGPORT:-5432}"
SRC="${SOURCE_DB:-adminimalist}"
DST="${SRC}_restore_drill"
DUMP="$(mktemp -d)/backup.dump"
TABLES="tenants users memberships apps app_versions policies records workflow_events comments notifications deliveries exports audit_log jobs"
count() { for t in $TABLES; do printf "%s=%s " "$t" "$(psql "$ADMIN/$1" -tAc "SELECT count(*) FROM $t")"; done; }

pg_dump "$ADMIN/$SRC" -Fc -f "$DUMP"
echo "backup: $DUMP ($(du -h "$DUMP" | cut -f1))"
psql "$ADMIN/postgres" -qc "DROP DATABASE IF EXISTS $DST" -c "CREATE DATABASE $DST"
pg_restore -d "$ADMIN/$DST" --no-owner --role="${PGUSER}" "$DUMP"
A="$(count "$SRC")"; B="$(count "$DST")"
echo "source:   $A"; echo "restored: $B"
[ "$A" = "$B" ] || { echo "RESTORE MISMATCH"; exit 1; }
DATABASE_ADMIN_URL="$ADMIN/$DST" npx tsx scripts/migrate.ts   # forward recovery path: migrations idempotent on restored data
psql "$ADMIN/$DST" -tAc "SELECT 'rls_enabled_tables=' || count(*) FROM pg_class WHERE relrowsecurity AND relforcerowsecurity"
psql "$ADMIN/postgres" -qc "DROP DATABASE $DST"
echo "RESTORE OK"
