# Operations

## Processes
| Process | Command | Notes |
|---|---|---|
| web | `node server.js` (image target `web`) / `npm start` | stateless; scale horizontally |
| worker | `npx tsx worker/index.ts` (image target `worker`) | safe to run N replicas (`FOR UPDATE SKIP LOCKED`) |
| migrate | `npx tsx scripts/migrate.ts` | run once per deploy **before** web/worker; advisory-locked; idempotent |

## Configuration (secret references — never commit values)
| Variable | Secret | Purpose |
|---|---|---|
| `DATABASE_URL` | yes | app role (non-owner, `NOBYPASSRLS`) — RLS applies |
| `DATABASE_ADMIN_URL` | yes | owner role, migrations only |
| `APP_DB_ROLE` / `APP_DB_PASSWORD` | yes | app role created/granted by migrate |
| `NEXTAUTH_SECRET` | yes | session JWT signing |
| `NEXTAUTH_URL` | no | public base URL (also used in invitation links) |
| `EMAIL_TRANSPORT` | no | `test` (default, writes `email_outbox`). No real provider is implemented yet — any other value fails jobs visibly |
| `EXPORT_RETENTION_HOURS` | no | default 24 |
| `JOB_MAX_ATTEMPTS` / `JOB_BACKOFF_MS` / `JOB_STUCK_AFTER` | no | defaults 5 / 2000 (exponential) / `5 minutes` |
| `MAX_RECORDS_PER_APP` | no | default 20000; above this list/report/export return 503 rather than truncated data |
| `GIT_SHA` | no | reported by `/api/health` |

## Health
- `GET /api/health` — liveness (no dependencies), returns commit.
- `GET /api/ready` — 200 only if DB reachable, all migrations applied, and a worker heartbeat < 60 s; includes job counts (pending/dead/stuck).

## Logs
JSON lines on stdout: `{t, level, msg, tenant, user, record, app, action, job, kind, attempts, ms, error}`. Only whitelisted keys are emitted,
so record values cannot reach logs. Audit events: `audit_log` table (names of changed fields only).

## Alerts (recommended thresholds)
| Signal | Source | Alert |
|---|---|---|
| readiness failing | `/api/ready` | non-200 for 2 min |
| no live worker | `/api/ready` `workers.live = 0` | immediately |
| dead jobs | `/api/ready` `jobs.dead` increasing | > 0 new in 15 min |
| stuck jobs | `jobs.stuck` | > 0 for 10 min |
| `level=error` log rate | log pipeline | > 5/min |
| record-count bound | log msg `app exceeds supported record count` | any |

## Procedures
**Failed / dead jobs** — Admin → Operations lists dead, retrying, and stuck jobs with last error (tenant-scoped). Fix the cause
(e.g. transport config), then **Retry** (resets attempts; audited as `job.retry`). Notification retries are idempotent (dedup per event × recipient × channel).
**Stuck jobs** — a job `running` longer than `JOB_STUCK_AFTER` is reclaimed automatically by any worker.
**Delivery history** — Admin → Operations → Delivery history (recipient, channel, template version, status).
**Failed exports** — Admin → Operations → Exports (status/error). Users regenerate from Reports & exports. Expired files are purged by the worker (retention sweep each minute).
**Backup/restore** — `scripts/backup-restore-drill.sh` (pg_dump -Fc → pg_restore → row-count compare → migrate). Production should use managed PITR; run the drill against a staging snapshot.

## Performance envelope (observed, see readiness)
5,000 records/app, sequential requests on a single dev host: create p95 16 ms, approve p95 12 ms, filtered list p95 448 ms,
report p95 426 ms, export end-to-end p95 0.9 s. Policy evaluation is in-process per app; list/report cost grows linearly with records per app.
