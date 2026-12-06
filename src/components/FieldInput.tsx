import type { FieldDef } from "@/lib/config";

export function FieldInput({ f, value }: { f: FieldDef; value?: unknown }) {
  const v = value == null ? "" : String(value);
  const id = `f_${f.name}`;
  return (
    <div>
      <label htmlFor={id}>{f.label}{f.required ? " *" : ""}</label>
      {f.type === "textarea" ? <textarea id={id} name={f.name} defaultValue={v} rows={3} />
        : f.type === "select" ? (
          <select id={id} name={f.name} defaultValue={v}>
            <option value="">—</option>
            {f.options?.map((o) => <option key={o} value={o}>{o}</option>)}
          </select>)
        : <input id={id} name={f.name} type={f.type === "number" ? "number" : f.type === "date" ? "date" : "text"} step={f.type === "number" ? "any" : undefined} defaultValue={v} />}
    </div>
  );
}

export function ErrorBox({ error }: { error?: string }) {
  return error ? <div className="error" role="alert">{error}</div> : null;
}

export function formInput(fd: FormData, names: string[]) {
  const out: Record<string, unknown> = {};
  for (const n of names) if (fd.has(n)) out[n] = fd.get(n);
  return out;
}
