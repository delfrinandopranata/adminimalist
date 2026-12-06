import { describe, expect, it } from "vitest";
import { Policy, isValidPair, type Rule } from "../src/lib/policy";

const A = "app-1";
const rule = (r: Partial<Rule>): Rule => ({ app_id: A, role: "r", effect: "allow", action: "view", scope: "record", field: null, transition: null, condition: {}, ...r });
const rec = { app_id: A, created_by: "u1", state: "draft" };
const base = [rule({ scope: "app" }), rule({}), rule({ scope: "field", field: "*" })];

describe("single authorization policy", () => {
  it("denies by default", () => {
    const p = new Policy([], { userId: "u1", roles: ["r"] });
    expect(p.canOpenApp(A)).toBe(false);
    expect(p.canViewRecord(rec)).toBe(false);
    expect(p.isAdmin()).toBe(false);
  });
  it("ignores rules for roles the subject lacks and other apps", () => {
    const p = new Policy([rule({ scope: "app", role: "x" }), rule({ scope: "app", app_id: "other" })], { userId: "u1", roles: ["r"] });
    expect(p.canOpenApp(A)).toBe(false);
  });
  it("explicit deny wins over any allow, regardless of order or role", () => {
    const rules = [...base, rule({ role: "r2", effect: "deny", scope: "field", field: "secret" })];
    const p = new Policy(rules, { userId: "u1", roles: ["r", "r2"] });
    expect(p.canViewField(rec, "title")).toBe(true);
    expect(p.canViewField(rec, "secret")).toBe(false);
    const p2 = new Policy([rule({ effect: "deny", scope: "field", field: "secret" }), ...base], { userId: "u1", roles: ["r"] });
    expect(p2.canViewField(rec, "secret")).toBe(false);
  });
  it("pairs actions with scopes", () => {
    expect(isValidPair("edit", "app")).toBe(false);
    expect(isValidPair("create", "record")).toBe(false);
    expect(isValidPair("admin", "workspace")).toBe(true);
    // An invalid pair in the data can never grant anything
    const p = new Policy([...base, rule({ action: "create", scope: "record" })], { userId: "u1", roles: ["r"] });
    expect(p.canAppAction("create", A)).toBe(false);
  });
  it("editing requires viewing (record and cell)", () => {
    const editOnly = [rule({ scope: "app" }), rule({ action: "edit" }), rule({ action: "edit", scope: "field", field: "*" })];
    const p = new Policy(editOnly, { userId: "u1", roles: ["r"] });
    expect(p.canEditRecord(rec)).toBe(false);
    const hiddenCell = [...base, rule({ action: "edit" }), rule({ action: "edit", scope: "field", field: "*" }), rule({ effect: "deny", scope: "field", field: "secret" })];
    const p2 = new Policy(hiddenCell, { userId: "u1", roles: ["r"] });
    expect(p2.canEditField(rec, "title")).toBe(true);
    expect(p2.canEditField(rec, "secret")).toBe(false);
  });
  it("evaluates own/state conditions against the record", () => {
    const rules = [rule({ scope: "app" }), rule({ condition: { own: true, states: ["draft"] } }), rule({ scope: "field", field: "*" })];
    const p = new Policy(rules, { userId: "u1", roles: ["r"] });
    expect(p.canViewRecord(rec)).toBe(true);
    expect(p.canViewRecord({ ...rec, created_by: "u2" })).toBe(false);
    expect(p.canViewRecord({ ...rec, state: "submitted" })).toBe(false);
  });
  it("scopes transitions by name", () => {
    const p = new Policy([...base, rule({ action: "transition", transition: "submit" })], { userId: "u1", roles: ["r"] });
    expect(p.canTransition(rec, "submit")).toBe(true);
    expect(p.canTransition(rec, "approve")).toBe(false);
  });
});
