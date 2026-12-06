# Release readiness — Adminimalist

Status values: **pending · in progress · verified · blocked**. Evidence is observed output from the commands listed; no secrets or customer data (synthetic users/records only).

| Field | Value |
|---|---|
| Starting commit | none — repository was empty (unborn `master`, no remote branches) |
| Branch | `claude/adminimalist-foundation` (pushed) |
| Candidate commit | `93c7381a957d4d353586cb78e826294ece7faa00` |
| Local artifacts | `adminimalist-web:93c7381` sha256:fd5c6159a700ab99…, `adminimalist-worker:93c7381` sha256:3d7bf3410bff1c8f… (not in a registry) |
| Baseline failures | none (empty repo; no pre-existing checks) |
| Overall | **NOT release-ready** — Gate C (staging) and CI execution are blocked by missing access; see "Release owner next actions" |

## Milestones
| # | Milestone | Status | Evidence |
|---|---|---|---|
| 1 | Tenant + authorization foundation | verified | `tests/policy.test.ts` (7), RLS tests in `tests/integration.test.ts`; docs/authorization.md |
| 2 | First end-to-end flow (Expense Request) | verified | e2e "Expense Request…" on local stack and on Compose containers |
| 3 | Configurable module UIs (form builder, policies, ops) | verified | e2e "form builder…", "invitation and operations view", "admin manages roles…" |
| 4 | Production controls | verified (local) | /api/health, /api/ready (+worker heartbeat), JSON logs w/ key whitelist, security headers, login throttle, audit log |
| 5 | Staging verification | **blocked** | no authorized staging environment/credentials provided |
| 6 | Release handoff | in progress | runbook written; draft PR blocked (see D) |

## Modules
| Module | Status | Evidence (all `npm test` on real PostgreSQL + real worker unless noted) |
|---|---|---|
| User & authorization | verified | membership, roles, invitation (hashed single-use token), deactivation/reactivation, audit of access changes, revocation across pages/API/exports/notifications (`tests/modules.test.ts` "User module…", e2e revocation). Assignments are **role-scoped** (policies + `notify_roles`); per-user assignment is not implemented (assumption A3). |
| Forms | verified | draft → preview → publish UI; server-side validation vs published schema + cell permissions; `form_version` stored per record; v1 record readable/editable after v2 publish; idempotency key (sequential + 3 concurrent → 1 record); actionable messages ("Purpose is required", "select needs options") |
| Workflow | verified | versioned with the form; submission starts at the initial state; role assignment; approve/reject; `workflow_events` (actor, time, outcome); concurrent approve/reject → exactly one transition + 409; idempotent retry via `expected_state`; bulk per-record authz; operator view + retry; stuck-job reclaim |
| Communication | verified (test transport) / **blocked** (real provider) | per-recipient redacted rendering, versioned template (`template_version`), recipient resolution (roles + creator, re-authorized at send), queued delivery, retry limit → dead, dedup (duplicate job → 1 inbox + 1 email), delivery history UI. No launch email provider implemented/configured. |
| Reporting | verified | report UI/API with state/field filters, pagination, permission-before-aggregate, async exports, recheck at download (role change → 409, revoked → 403), failed export visible to operators, retention purge → 410 |

## Cross-module scenario
| Check | Status | Evidence |
|---|---|---|
| Two synthetic tenants; requester/approver/reporter/restricted users | verified | `scripts/demo.ts` (acme: alice/mark/fiona/hana/admin; globex: eve) |
| Publish form → submit → workflow → approver notified → decision → report + export via the real UI | verified | e2e "Expense Request…" (+ "form builder…" publishes a new app through the UI) — `/tmp` logs summarized below |
| Other tenant cannot view/modify/approve/export | verified | modules.test "another tenant…", e2e "cross-tenant…" (page Not found, API 404) |
| Restricted field not readable/writable/inferable (UI, API, filters, reports, exports, jobs) | verified | integration "manager sees… never the hidden bank account", e2e asserts on page/API/CSV/notifications; container logs grep for synthetic hidden values: 0 matches |
| Retry submission/job; racing approvals | verified | idempotency + race + dedup tests |
| Empty / loading / error / permission states | verified except loading | empty ("No records yet"), validation errors, Not-found permission state covered by e2e; `loading.tsx`/`error.tsx` exist but are **not** asserted by a test |

## Release gates
### A. Quality — **blocked** (CI execution); all checks pass locally
| Check | Command | Result @ candidate |
|---|---|---|
| Lint | `npx eslint .` | exit 0 |
| Types | `npx tsc --noEmit` | exit 0 |
| Unit + integration | `npx vitest run` (×2) | 37/37 passed both runs |
| Build | `npm run build` | exit 0 |
| E2E local | `npx playwright test` | 6/6 passed ×3 consecutive runs. Earlier run had 1 flaky (test race when downloading export; fixed in 93c7381) |
| E2E containers | Compose (images above), `E2E_BASE_URL=:3100` | 6/6 passed |
| Dependency audit | `npm audit --omit=dev --audit-level=high` | 0 vulnerabilities (after upgrading next 16.5.0, next-auth 4.24.15, zod 4.6.7) |
| Secret scan | `gitleaks git /repo` (ghcr.io/gitleaks/gitleaks) | no leaks found |
| CI pipeline | `ci/github-actions-ci.yml` | **blocked**: push token lacks `workflow` scope, so the file cannot live in `.github/workflows/`. Unblock: maintainer copies it to `.github/workflows/ci.yml` and runs CI on the candidate. |

### B. Operations & data — **in progress**
| Check | Status | Evidence |
|---|---|---|
| Migrations on fresh DB | verified | `scripts/verify-migration-upgrade.sh`: 001,002,003 applied |
| Migrations on prior-version data | verified | same script: 500 v1 records → form_version=1 ×500, app v1 published, 500 history rows, "UPGRADE OK"; rerun no-op |
| Backup restore + forward recovery (disposable) | verified | `scripts/backup-restore-drill.sh`: row counts identical across 14 tables, migrate on restored copy OK, 13 tables with forced RLS, "RESTORE OK" |
| App rollback to previous image | pending | not demonstrated (no prior released image exists). Next: after first staging deploy, redeploy previous digest and rerun smoke tests |
| Config, secret refs, health/readiness, logs, alerts, procedures | verified (documented + endpoints observed) | docs/operations.md; `/api/ready` 503 without worker, 200 with worker |
| Bounded performance | verified (local) | `scripts/perf.ts`, 5,000 records: create p95 16 ms, approve p95 12 ms, list p95 448 ms, report p95 426 ms, export e2e p95 894 ms — all within bounds (500/500/1500/1500/15000 ms) |

### C. Staging — **blocked**
No authorized staging environment, deploy pipeline, registry, or credentials were provided. Local Compose verification does **not** satisfy this gate.
Unblock: release owner provides staging target + credentials (or runs the pipeline), then: deploy candidate → record digest/env/migration output → `/api/health`, `/api/ready` → `E2E_BASE_URL=<staging> npm run test:e2e` → verify launch email provider with controlled recipients.

### D. Release handoff — **in progress**
| Item | Status |
|---|---|
| Deployment runbook (commit, artifacts, migration order, smoke tests, alerts, rollback) | verified — docs/release/runbook.md |
| Draft PR | **blocked**: remote has no base branch (repo was empty; only `claude/adminimalist-foundation` exists) and no PR-capable credential. PR body prepared in docs/release/pr-description.md |
| Protected merge + production deploy | owner-only (not attempted) |

## Assumptions & known limitations
- A1 Empty repo ⇒ stack per instructions (TS, Next.js, PostgreSQL, next-auth, worker, Compose).
- A2 Authorization is evaluated in-process per app; supported size `MAX_RECORDS_PER_APP`=20,000 (503 above, never truncated results).
- A3 Workflow "assignment" = role-based (approver roles), not named individual assignees.
- A4 Login throttle is per process; put a shared limiter at the edge for multi-instance production.
- A5 Email: only the `test` transport exists. A real provider is required before launch if email is a launch requirement.
- A6 Admin role intentionally has no data access; data access is granted only by policies.

## Release owner next actions (exact)
1. Create a base branch (e.g. `main`) on the remote, then open the draft PR from `claude/adminimalist-foundation` using docs/release/pr-description.md.
2. Copy `ci/github-actions-ci.yml` → `.github/workflows/ci.yml`; run CI on `93c7381` and record the run URL here.
3. Decide the launch email provider (A5); provide staging credentials and controlled recipients.
4. Provide/authorize a staging environment; run the runbook against it and fill Gate C evidence; demonstrate image rollback (Gate B).

## Resume checkpoint
Last verified commit: `93c7381`. Remaining: A (CI run), B (image rollback), C (staging), D (PR), real email provider. Next engineering action if access stays unavailable: none that changes gate status — work is waiting on the owner actions above.
