# Adminimalist

Multi-tenant SaaS for building internal apps from five shared modules: **Form**, **Communication**, **Report**, **Workflow**, **User**.
Stack: TypeScript, Next.js 16 (App Router), PostgreSQL 16 (row-level security), next-auth (credentials, JWT sessions), a separate Node worker, Docker Compose.

## Local startup

```bash
# Option A: Docker Compose (db + migrate/seed + web + worker)
docker compose up --build          # http://localhost:3000  (DB_PORT / WEB_PORT override host ports)

# Option B: local PostgreSQL 16
cp .env.example .env && export $(grep -v '^#' .env | xargs)
npm ci
npm run seed                       # migrations + synthetic demo data (two tenants)
npm run build && npm start         # web
npm run worker                     # worker (separate terminal)
```

Synthetic users (password `demo-password-1`): `admin@acme.test` (admin only — no data access),
`alice@acme.test` (requester), `mark@acme.test` (approver), `fiona@acme.test` (finance/reporter),
`hana@acme.test` (HR), `eve@globex.test` (other tenant).

## Checks

```bash
npm run lint && npm run typecheck
npm test                    # unit + integration: real PostgreSQL (adminimalist_test) + real worker process
npm run test:e2e            # Playwright against a running web + worker (E2E_BASE_URL, default :3000)
scripts/verify-migration-upgrade.sh   # fresh + prior-version upgrade
scripts/backup-restore-drill.sh       # dump/restore/forward-recovery drill
npx tsx scripts/perf.ts               # bounded-performance workload (needs running stack)
```

CI definition: `ci/github-actions-ci.yml` (copy to `.github/workflows/` — the automation token used here lacks the `workflow` scope).

Docs: [authorization](docs/authorization.md) · [operations](docs/operations.md) · [release runbook](docs/release/runbook.md) · [readiness](docs/release/readiness.md)
