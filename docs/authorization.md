# Authorization model

One policy engine (`src/lib/policy.ts`) is used by every entry point: pages, server actions, JSON API, bulk actions,
search, filters, reports, exports (generation **and** download), and worker jobs (notifications).

## Layers
1. **Tenant** — PostgreSQL RLS (`FORCE ROW LEVEL SECURITY`) on every tenant table; the app connects as a non-owner role and
   sets `app.tenant_id` per transaction. No tenant set ⇒ no rows. Non-members (or deactivated members) get **404** for the whole workspace.
2. **Role** — a membership has roles; policies are granted to roles.
3. **Action × scope** — each rule pairs an action with a scope (DB CHECK + engine): `admin×workspace`, `view×app`,
   `create|report|export×app`, `view|edit×record|field`, `transition|comment×record`. An invalid pair never grants.
4. **Record** — rule conditions `own` and `states` are evaluated against the concrete record.
5. **Cell** — field-scope rules (`field` or `*`) evaluated on a concrete record (conditions apply to cells too).

## Combination and conflict resolution
- **Deny by default**: no matching allow ⇒ denied.
- **Explicit deny wins**: any matching deny (from any of the subject's roles) overrides all allows.
- Roles are unioned for allows. Because a deny binds every holder, prefer narrow per-field *allows* for role-specific restrictions
  (e.g. employees get explicit edit grants for the fields they may write, instead of a deny on `approver_note` that would also bind managers who are employees).
- **Editing requires viewing**: `canEditRecord = canViewRecord ∧ edit×record`; `canEditField = canEditRecord ∧ canViewField ∧ edit×field`.
  Transition and comment also require viewing the record. Every app action also requires `view×app`.
- `admin×workspace` grants administration (members, policies, apps, operations) but **no data access** by itself.

## Non-disclosure rules
- Hidden cells are **omitted** (key absent) from API/page responses, search matching, filters, report groups/sums, CSV exports,
  and per-recipient notification rendering (`[restricted]`).
- Invisible records return **404** (same as non-existent), including in bulk results.
- Filtering on a hidden field returns the same 400 as an unknown field; writing a hidden/read-only/unknown field returns the same 403.
- Counts/totals/aggregates are computed **after** record and cell filtering.
- Audit log and structured logs store field **names**, never values (logger whitelists metadata keys).
- Exports are generated with the requester's current permissions and re-checked at download: membership/role/policy changes
  since generation (access fingerprint) ⇒ 409; lost export permission ⇒ 403; expired ⇒ 410.
- Revocation is immediate: policies are loaded per request/job, never cached.
