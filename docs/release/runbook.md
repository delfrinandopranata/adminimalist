# Deployment runbook

**Candidate commit:** `93c7381a957d4d353586cb78e826294ece7faa00` (branch `claude/adminimalist-foundation`)
**Artifacts (local build, not pushed to a registry):** `adminimalist-web:93c7381` (sha256:fd5c6159a700…), `adminimalist-worker:93c7381` (sha256:3d7bf3410bff…).
The release pipeline must rebuild from the commit and record its own registry digests.

## Pre-deploy
1. CI green for the candidate (install `ci/github-actions-ci.yml` as `.github/workflows/ci.yml`).
2. Take a database snapshot / confirm PITR window.
3. Secrets present in the target environment: `DATABASE_URL`, `DATABASE_ADMIN_URL`, `APP_DB_PASSWORD`, `NEXTAUTH_SECRET`.

## Migration order
`001_foundation.sql` → `002_modules.sql` → `003_worker_heartbeat.sql`. All additive; 002 backfills `form_version=1`,
`app_versions` v1, and `workflow_events` for existing rows. Run the `migrate` job **before** rolling web/worker.
Do **not** run `scripts/seed.ts` outside local/staging (it creates demo users).

## Deploy
1. `migrate` job (owner credentials) → expect `migrations complete`.
2. Roll worker, then web (both are backward compatible with the migrated schema).

## Post-deploy smoke tests
1. `GET /api/health` → `{ok:true, commit:<sha>}`.
2. `GET /api/ready` → 200, `migrations.applied == expected`, `workers.live ≥ 1`, `jobs.dead == 0`.
3. With synthetic staging users: create Expense Request → submit → approver notification visible (bank account shown as `[restricted]`) →
   approve → report shows `approved` → export downloads without the hidden column. (Automated: `E2E_BASE_URL=<staging> npm run test:e2e` — creates synthetic records.)
4. Cross-tenant check: `eve@globex.test` gets 404 on `/t/acme`.

## Alert checks
Confirm alerts from docs/operations.md are wired and quiet for 30 minutes: readiness, worker liveness, dead/stuck jobs, error-log rate.

## Rollback triggers
Readiness failing > 5 min; any cross-tenant or hidden-field disclosure; dead jobs growing; error rate > 5/min sustained; p95 list/report > 3× envelope.

## Rollback / recovery
- **App rollback:** redeploy previous web/worker images. Migrations are additive, so older code keeps working against the new schema
  (new columns have defaults; old code ignores new tables). Exception: code older than 002 does not set `form_version` → prefer forward fix.
- **Forward recovery:** fix, rebuild, rerun pipeline; `migrate` is idempotent.
- **Data recovery:** restore snapshot/PITR into a new database, verify with the row-count comparison in `scripts/backup-restore-drill.sh`, repoint `DATABASE_URL`.
- Jobs are idempotent (dedup keys); after recovery, use Operations → Retry for dead jobs.

## Ownership
Protected-branch merge and production deployment are performed by the authorized release owner only.
