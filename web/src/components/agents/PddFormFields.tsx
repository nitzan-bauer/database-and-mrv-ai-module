"use client";

import { useState } from "react";
import { parseRows, type FormColumn, type FormField } from "@/lib/pdd/formXml";
import { isEmptyValue } from "@/lib/pdd/formModel";

/** Who the value on screen came from. */
export type FormSource = "system" | "rebeka" | "you";

const SOURCE_LABEL: Record<FormSource, string> = { system: "system data", rebeka: "Rebeka", you: "you" };
const INPUT = "w-full rounded-md border border-line bg-white px-2 py-1 text-[12px]";

/**
 * One section's Word table cells and checkboxes — the same values the document builder writes into them. Each field
 * saves on its own; a value saved here is the person's, and Rebeka leaves it alone from then on.
 */
export function PddFormFields({
  fields,
  values,
  sources,
  onSave,
}: {
  fields: FormField[];
  values: Record<string, string>;
  sources: Record<string, FormSource>;
  /** Resolves to an error message, or null when saved. */
  onSave: (fieldId: string, value: string | null) => Promise<string | null>;
}) {
  const filled = fields.filter((f) => !isEmptyValue(f, values[f.id])).length;

  return (
    <details open={fields.length <= 12} className="rounded-md border border-line bg-cream/40 p-2">
      <summary className="cursor-pointer text-[10.5px] font-semibold uppercase tracking-wide text-faint">
        Tables &amp; checkboxes in the document — {filled}/{fields.length} filled
      </summary>
      <div className="mt-2 max-h-96 space-y-2.5 overflow-y-auto pr-1">
        {fields.map((f) => (
          <Field key={f.id} field={f} value={values[f.id] ?? ""} source={sources[f.id]} onSave={onSave} />
        ))}
      </div>
    </details>
  );
}

function Field({
  field,
  value,
  source,
  onSave,
}: {
  field: FormField;
  value: string;
  source?: FormSource;
  onSave: (fieldId: string, value: string | null) => Promise<string | null>;
}) {
  const [draft, setDraft] = useState(value);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(next: string) {
    if (next.trim() === value.trim()) return;
    setSaving(true);
    setError(await onSave(field.id, next.trim() || null));
    setSaving(false);
  }

  return (
    <div>
      <p className="text-[11px] leading-snug text-pine-700">
        {field.label}
        {source && <span className="ml-1.5 rounded-full bg-white px-1.5 py-px font-mono text-[9.5px] text-faint">{SOURCE_LABEL[source]}</span>}
      </p>
      <div className="mt-1">
        {field.kind === "choice" ? (
          <div className="flex flex-wrap gap-1.5">
            {field.options.map((option) => (
              <button
                key={option}
                type="button"
                aria-pressed={draft === option}
                onClick={() => {
                  const next = draft === option ? "" : option;
                  setDraft(next);
                  void save(next);
                }}
                className={
                  "rounded-md border px-2.5 py-1 text-left text-[11.5px] font-semibold " +
                  (draft === option ? "border-sage-300 bg-sage-50 text-sage-700" : "border-line bg-white text-muted hover:bg-cream")
                }
              >
                {draft === option ? "☒" : "☐"} {option}
              </button>
            ))}
          </div>
        ) : field.kind === "list" ? (
          <Rows
            columns={field.columns}
            value={draft}
            onChange={setDraft}
            onCommit={(next) => void save(next)}
          />
        ) : field.options ? (
          <select
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              void save(e.target.value);
            }}
            className={INPUT}
          >
            <option value="">—</option>
            {draft && !field.options.includes(draft) && <option value={draft}>{draft}</option>}
            {field.options.map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </select>
        ) : (
          <textarea
            value={draft}
            rows={Math.min(14, Math.max(draft.length > 90 ? 3 : 1, draft.split("\n").length))}
            placeholder={field.hint?.slice(0, 200)}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={() => void save(draft)}
            className={INPUT}
          />
        )}
      </div>
      {saving && <p className="mt-0.5 text-[10px] text-faint">saving…</p>}
      {error && <p className="mt-0.5 text-[10.5px] text-danger">{error}</p>}
    </div>
  );
}

/** A table with a variable number of rows. The value is the rows as JSON; a row with nothing in it is not saved. */
function Rows({
  columns,
  value,
  onChange,
  onCommit,
}: {
  columns: FormColumn[];
  value: string;
  onChange: (value: string) => void;
  onCommit: (value: string) => void;
}) {
  const [rows, setRows] = useState<string[][]>(() => {
    const parsed = parseRows(value);
    return parsed.length ? parsed : [columns.map(() => "")];
  });

  function serialize(next: string[][]) {
    const kept = next.filter((row) => row.some((cell) => cell.trim()));
    return kept.length ? JSON.stringify(kept) : "";
  }
  function update(next: string[][]) {
    setRows(next);
    onChange(serialize(next));
  }

  return (
    <div className="space-y-1.5">
      {rows.map((row, r) => (
        <div key={r} className="flex items-start gap-1.5 rounded-md border border-line bg-white/60 p-1.5">
          <div className="grid flex-1 grid-cols-1 gap-1 sm:grid-cols-2">
            {columns.map((column, c) => (
              <label key={c} className="block text-[10px] text-faint">
                {column.label}
                <input
                  type="text"
                  value={row[c] ?? ""}
                  placeholder={column.options?.join(" / ") ?? column.hint?.slice(0, 120)}
                  onChange={(e) => update(rows.map((x, i) => (i === r ? columns.map((_, j) => (j === c ? e.target.value : (x[j] ?? ""))) : x)))}
                  onBlur={() => onCommit(serialize(rows))}
                  className={INPUT}
                />
              </label>
            ))}
          </div>
          <button
            type="button"
            aria-label="Remove row"
            onClick={() => {
              const next = rows.filter((_, i) => i !== r);
              const shown = next.length ? next : [columns.map(() => "")];
              update(shown);
              onCommit(serialize(shown));
            }}
            className="text-[12px] text-faint hover:text-danger"
          >
            ✕
          </button>
        </div>
      ))}
      <button
        type="button"
        onClick={() => setRows([...rows, columns.map(() => "")])}
        className="rounded-md border border-line bg-white px-2 py-0.5 text-[11px] font-semibold text-muted hover:bg-cream"
      >
        + Add row
      </button>
    </div>
  );
}
