// The single authorization policy for every module (Form, Communication, Report, Workflow, User).
// Rules: deny by default; an explicit matching deny always wins; every rule pairs an action with a scope;
// editing (record or field) additionally requires viewing the same thing.

export type Action = "admin" | "view" | "create" | "edit" | "transition" | "comment" | "report" | "export";
export type Scope = "workspace" | "app" | "record" | "field";

export interface Rule {
  app_id: string | null;
  role: string;
  effect: "allow" | "deny";
  action: Action;
  scope: Scope;
  field: string | null;
  transition: string | null;
  condition: { own?: boolean; states?: string[] };
}

export interface Subject { userId: string; roles: string[] }
export interface RecordRef { app_id: string; created_by: string; state: string }

const PAIRS: Record<Action, Scope[]> = {
  admin: ["workspace"], create: ["app"], report: ["app"], export: ["app"],
  view: ["app", "record", "field"], edit: ["record", "field"], transition: ["record"], comment: ["record"],
};

export function isValidPair(action: string, scope: string): boolean {
  return (PAIRS as Record<string, string[]>)[action]?.includes(scope) ?? false;
}

function conditionMatches(rule: Rule, subject: Subject, rec?: RecordRef): boolean {
  const c = rule.condition ?? {};
  if (!c.own && !c.states) return true;
  if (!rec) return false; // conditional rules never match without a concrete record
  if (c.own && rec.created_by !== subject.userId) return false;
  if (c.states && !c.states.includes(rec.state)) return false;
  return true;
}

interface Query { action: Action; scope: Scope; appId?: string; record?: RecordRef; field?: string; transition?: string }

function decide(rules: Rule[], s: Subject, q: Query): boolean {
  if (!isValidPair(q.action, q.scope)) return false;
  let allowed = false;
  for (const r of rules) {
    if (!s.roles.includes(r.role)) continue;
    if (r.action !== q.action || r.scope !== q.scope) continue;
    if (r.app_id && r.app_id !== q.appId) continue;
    if (q.scope === "field" && r.field !== "*" && r.field !== q.field) continue;
    if (q.action === "transition" && r.transition && r.transition !== q.transition) continue;
    if (!conditionMatches(r, s, q.record)) continue;
    if (r.effect === "deny") return false; // explicit denial wins
    allowed = true;
  }
  return allowed; // deny by default
}

export class Policy {
  constructor(private rules: Rule[], readonly subject: Subject) {}

  isAdmin() { return decide(this.rules, this.subject, { action: "admin", scope: "workspace" }); }
  canOpenApp(appId: string) { return decide(this.rules, this.subject, { action: "view", scope: "app", appId }); }
  canAppAction(action: "create" | "report" | "export", appId: string) {
    return this.canOpenApp(appId) && decide(this.rules, this.subject, { action, scope: "app", appId });
  }
  canViewRecord(rec: RecordRef) {
    return this.canOpenApp(rec.app_id) && decide(this.rules, this.subject, { action: "view", scope: "record", appId: rec.app_id, record: rec });
  }
  canEditRecord(rec: RecordRef) {
    return this.canViewRecord(rec) && decide(this.rules, this.subject, { action: "edit", scope: "record", appId: rec.app_id, record: rec });
  }
  canTransition(rec: RecordRef, transition: string) {
    return this.canViewRecord(rec) && decide(this.rules, this.subject, { action: "transition", scope: "record", appId: rec.app_id, record: rec, transition });
  }
  canComment(rec: RecordRef) {
    return this.canViewRecord(rec) && decide(this.rules, this.subject, { action: "comment", scope: "record", appId: rec.app_id, record: rec });
  }
  /** Cell-level read: record must be visible and the field visible. */
  canViewField(rec: RecordRef, field: string) {
    return this.canViewRecord(rec) && decide(this.rules, this.subject, { action: "view", scope: "field", appId: rec.app_id, record: rec, field });
  }
  /** Cell-level write: requires editing the record AND viewing the field AND editing the field. */
  canEditField(rec: RecordRef, field: string) {
    return this.canEditRecord(rec) && this.canViewField(rec, field) &&
      decide(this.rules, this.subject, { action: "edit", scope: "field", appId: rec.app_id, record: rec, field });
  }
}
