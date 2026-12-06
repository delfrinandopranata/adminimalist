import { z } from "zod";

// App definitions are data: each app composes the shared modules through this config.
export const FieldDef = z.object({
  name: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/),
  label: z.string(),
  type: z.enum(["text", "textarea", "number", "date", "select"]),
  required: z.boolean().default(false),
  options: z.array(z.string()).optional(),
});
export const TransitionDef = z.object({
  name: z.string().regex(/^[a-z][a-z0-9_]*$/), label: z.string(), from: z.array(z.string()), to: z.string(),
  notify_roles: z.array(z.string()).default([]),
});
export const AppConfig = z.object({
  fields: z.array(FieldDef).min(1),
  list_fields: z.array(z.string()).min(1),
  title_field: z.string(),
  workflow: z.object({ initial: z.string(), states: z.array(z.string()).min(1), transitions: z.array(TransitionDef) }),
  reports: z.array(z.object({ name: z.string(), label: z.string(), group_by: z.string(), sum: z.string().optional() })).default([]),
  notification_template: z.string().default("{{title}} is now {{state}}"),
});
export type AppConfig = z.infer<typeof AppConfig>;
export type FieldDef = z.infer<typeof FieldDef>;

export function parseValue(f: FieldDef, raw: unknown): { ok: true; value: unknown } | { ok: false; error: string } {
  const s = raw == null ? "" : String(raw).trim();
  if (s === "") return f.required ? { ok: false, error: `${f.label} is required` } : { ok: true, value: null };
  if (s.length > 4000) return { ok: false, error: `${f.label} is too long` };
  switch (f.type) {
    case "number": { const n = Number(s); return Number.isFinite(n) ? { ok: true, value: n } : { ok: false, error: `${f.label} must be a number` }; }
    case "date": return /^\d{4}-\d{2}-\d{2}$/.test(s) ? { ok: true, value: s } : { ok: false, error: `${f.label} must be YYYY-MM-DD` };
    case "select": return f.options?.includes(s) ? { ok: true, value: s } : { ok: false, error: `${f.label} has an invalid option` };
    default: return { ok: true, value: s };
  }
}
