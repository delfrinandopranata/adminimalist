# Adminimalist release candidate (draft)

Candidate: `93c7381a957d4d353586cb78e826294ece7faa00`

Builds Adminimalist from an empty repository: multi-tenant (PostgreSQL RLS) Next.js app + separate worker, with the five modules
(User/authorization, Forms, Workflow, Communication, Reporting), one deny-by-default policy engine, and synthetic two-tenant demo data.

## Verification (local, see docs/release/readiness.md)
- lint, typecheck, build: pass; 37 integration/unit tests on real PostgreSQL + real worker: pass; 6 Playwright UI flows on local and containerized stacks: pass
- npm audit (prod, high): 0; gitleaks: no leaks
- migration fresh + prior-version upgrade, backup/restore drill, performance envelope: pass

## Not yet verified
- CI run (workflow file must be installed by a maintainer: `ci/github-actions-ci.yml`)
- Staging deployment and launch email provider
- Image rollback demonstration

Docs: docs/authorization.md, docs/operations.md, docs/release/runbook.md
