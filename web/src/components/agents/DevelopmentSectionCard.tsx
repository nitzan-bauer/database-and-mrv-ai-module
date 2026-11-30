"use client";

import { useState, useTransition } from "react";
import type { ToolResult } from "@/lib/tools/context";
import type { UpdatedPddSectionStatus } from "@/lib/tools/updatePddSectionStatus";
import type { StructuredFieldDef } from "@/lib/pdd/structuredFields";

type UpdateAction = (input: {
  projectId: string;
  templateId: string;
  sectionIndex: number;
  status?: "pending" | "answered" | "skipped";
  inputText?: string;
  missingInputsAnswer?: string;
  reviewComment?: string;
  devApproved?: boolean;
  structuredField?: { fieldKey: string; fieldValue: string | null };
}) => Promise<ToolResult<UpdatedPddSectionStatus>>;

/** One real row of the Estimated GHG Emission Reductions and Removals table — same shape getGhgReductionRows returns. */
export interface GhgTableRowView {
  startDisplay: string;
  endDisplay: string;
  totalTco2e: number;
  extrapolated: boolean;
}

/**
 * One section's review card — Nitzan's own 4-window spec: Rebeka's
 * answer + what she's still missing on top, Nitzan's comments and his
 * answers to the missing inputs underneath. A section is "closed" only
 * when both halves of the spec's 2-condition rule are true: Nitzan
 * clicked Approved, AND nothing is still missing from the drafted
 * answer (extractNeedsMarkers empty) — "Rebeka confirms she received
 * everything" is read directly off the current draft rather than a
 * second manual toggle a person could forget to click.
 */
export function DevelopmentSectionCard({
  projectId,
  templateId,
  sectionIndex,
  sectionNumber,
  sectionTitle,
  guidance,
  draftedText,
  inputText: initialInputText,
  missingInputs,
  reviewComment: initialReviewComment,
  devApproved: initialDevApproved,
  ghgTable,
  structuredFields,
  structuredValues,
  action,
}: {
  projectId: string;
  templateId: string;
  sectionIndex: number;
  sectionNumber?: string;
  sectionTitle: string;
  /** Verra's own guidance/question text for this section, verbatim from the registered template. */
  guidance?: string | null;
  draftedText: string | null;
  inputText: string | null;
  missingInputs: string[];
  reviewComment: string | null;
  devApproved: boolean;
  /**
   * Real rows from mrv.ghg_reduction_estimates (same source and same
   * shape the actual docx table is built from) — when set, Rebeka's
   * answer renders as a real table instead of drafted_text prose. This
   * table is never something Rebeka wrote: it's read the same way
   * fillGhgReductionsTable reads it for the live document, so what's
   * shown here and what ends up in the PDD can never drift apart.
   */
  ghgTable?: GhgTableRowView[];
  /**
   * 0082 — when this section's real content is a Word table + Yes/No
   * checkboxes rather than prose (structuredFields.ts's config), Rebeka's
   * answer renders as an editable form (a date field per table row, a
   * Yes/No toggle per question) instead of a prose box — the same values
   * injectPddTemplate.ts writes into those exact table cells/checkboxes.
   */
  structuredFields?: StructuredFieldDef[];
  structuredValues?: Record<string, string | null>;
  action: UpdateAction;
}) {
  const [inputText, setInputText] = useState(initialInputText ?? "");
  const [reviewComment, setReviewComment] = useState(initialReviewComment ?? "");
  const [devApproved, setDevApproved] = useState(initialDevApproved);
  const [savedInput, setSavedInput] = useState(true);
  const [savedComment, setSavedComment] = useState(true);
  const [pending, start] = useTransition();

  const closed = devApproved && missingInputs.length === 0;

  function saveInputText() {
    start(async () => {
      const res = await action({ projectId, templateId, sectionIndex, missingInputsAnswer: inputText });
      setSavedInput(true);
      if (res.ok && savedComment) setReviewComment(res.data.reviewComment ?? "");
    });
  }
  function saveReviewComment() {
    start(async () => {
      await action({ projectId, templateId, sectionIndex, reviewComment });
      setSavedComment(true);
    });
  }
  function toggleApproved() {
    const next = !devApproved;
    start(async () => {
      const res = await action({ projectId, templateId, sectionIndex, devApproved: next });
      setDevApproved(next);
      // Withdrawing an approval leaves a redraft note server-side; show it (unless something unsaved is typed).
      if (res.ok && savedComment) setReviewComment(res.data.reviewComment ?? "");
    });
  }

  return (
    <div className="rounded-lg border border-line bg-white p-3">
      <div className="mb-2 flex items-center justify-between">
        <h4 className="text-[13px] font-bold text-pine-700">
          {sectionNumber && <span className="mr-1.5 font-mono text-faint">{sectionNumber}</span>}
          {sectionTitle}
        </h4>
        <div className="flex items-center gap-2">
          <span
            className={
              "rounded-full px-2 py-0.5 font-mono text-[10px] " +
              (closed ? "bg-sage-100 text-sage-700" : "bg-cream text-faint")
            }
          >
            {closed ? "closed" : "open"}
          </span>
          <button
            type="button"
            onClick={toggleApproved}
            disabled={pending}
            className={
              "shrink-0 rounded-md border px-2 py-1 text-[11px] font-semibold disabled:cursor-not-allowed disabled:opacity-40 " +
              (devApproved
                ? "border-sage-300 bg-sage-50 text-sage-700 hover:bg-sage-100"
                : "border-line text-muted hover:bg-cream")
            }
          >
            {devApproved ? "✓ Approved" : "Approve"}
          </button>
        </div>
      </div>
      {guidance && <p className="mb-2 whitespace-pre-wrap text-[11.5px] italic text-muted">{guidance}</p>}

      <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
        {/* Row 1, Window A — Rebeka's answer (or the real table, for table-shaped sections) */}
        <div className="rounded-md border border-line bg-cream/40 p-2">
          <p className="mb-1 text-[10.5px] font-semibold uppercase tracking-wide text-faint">
            Rebeka&apos;s answer{ghgTable && " — real data, not written by Rebeka"}
            {structuredFields && structuredFields.length > 0 && " — table & checkboxes"}
          </p>
          {structuredFields && structuredFields.length > 0 ? (
            <StructuredFieldsForm
              projectId={projectId}
              templateId={templateId}
              sectionIndex={sectionIndex}
              fields={structuredFields}
              values={structuredValues ?? {}}
              action={action}
            />
          ) : ghgTable ? (
            <div className="max-h-56 overflow-auto">
              <table className="w-full text-[11px]">
                <thead>
                  <tr className="text-left text-faint">
                    <th className="pr-2 font-semibold">Vintage start</th>
                    <th className="pr-2 font-semibold">Vintage end</th>
                    <th className="pr-2 font-semibold">Net reductions+removals (tCO2e)</th>
                    <th className="font-semibold">Source</th>
                  </tr>
                </thead>
                <tbody>
                  {ghgTable.map((r, i) => (
                    <tr key={i} className="border-t border-line">
                      <td className="py-0.5 pr-2 text-pine-700">{r.startDisplay}</td>
                      <td className="py-0.5 pr-2 text-pine-700">{r.endDisplay}</td>
                      <td className="py-0.5 pr-2 font-mono text-pine-700">{Math.round(r.totalTco2e).toLocaleString("en-US")}</td>
                      <td className="py-0.5 text-faint">{r.extrapolated ? "extrapolated" : "founder-given"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="mt-1 text-[10.5px] italic text-faint">
                Baseline/project/leakage/net-reduction/net-removal breakdown per year needs a real VM0042 model
                run — not shown until then, never estimated.
              </p>
            </div>
          ) : (
            <div className="max-h-56 overflow-y-auto whitespace-pre-wrap text-[12px] text-pine-700">
              {draftedText?.trim() || <span className="italic text-faint">Not drafted yet.</span>}
            </div>
          )}
        </div>

        {/* Row 1, Window B — missing inputs */}
        <div className="rounded-md border border-line bg-cream/40 p-2">
          <p className="mb-1 text-[10.5px] font-semibold uppercase tracking-wide text-faint">Inputs Rebeka is missing</p>
          {missingInputs.length ? (
            <ul className="list-disc space-y-0.5 pl-4 text-[12px] text-earth-700">
              {missingInputs.map((need, i) => (
                <li key={i}>{need}</li>
              ))}
            </ul>
          ) : (
            <p className="text-[12px] italic text-sage-700">Nothing outstanding.</p>
          )}
        </div>

        {/* Row 2, Window A — comments/tasks to Rebeka */}
        <div>
          <p className="mb-1 text-[10.5px] font-semibold uppercase tracking-wide text-faint">Your comments / tasks for Rebeka</p>
          <textarea
            value={reviewComment}
            onChange={(e) => {
              setReviewComment(e.target.value);
              setSavedComment(false);
            }}
            onBlur={() => {
              if (!savedComment) saveReviewComment();
            }}
            placeholder="e.g. this is too vague — expand on the monitoring cadence…"
            rows={3}
            className="w-full rounded-md border border-line bg-white p-1.5 text-[12px]"
          />
        </div>

        {/* Row 2, Window B — your answers to the missing inputs */}
        <div>
          <p className="mb-1 text-[10.5px] font-semibold uppercase tracking-wide text-faint">Your answers to the missing inputs</p>
          <textarea
            value={inputText}
            onChange={(e) => {
              setInputText(e.target.value);
              setSavedInput(false);
            }}
            onBlur={() => {
              if (!savedInput) saveInputText();
            }}
            placeholder="Fill in what Rebeka is missing, above…"
            rows={3}
            className="w-full rounded-md border border-line bg-white p-1.5 text-[12px]"
          />
        </div>
      </div>
      {pending && <p className="mt-1 text-[10.5px] text-faint">saving…</p>}
    </div>
  );
}

/**
 * The editable form for a section whose real content is a Word table +
 * Yes/No checkboxes (structuredFields.ts) — a date field per table row,
 * a Yes/No toggle per question. Each field saves independently
 * (structuredField on the same updatePddSectionStatus action every other
 * field on this card already uses) so one field's save never blocks or
 * clobbers another's.
 */
function StructuredFieldsForm({
  projectId,
  templateId,
  sectionIndex,
  fields,
  values,
  action,
}: {
  projectId: string;
  templateId: string;
  sectionIndex: number;
  fields: StructuredFieldDef[];
  values: Record<string, string | null>;
  action: UpdateAction;
}) {
  const [local, setLocal] = useState<Record<string, string | null>>(values);
  const [dirty, setDirty] = useState<Record<string, boolean>>({});
  const [saving, setSaving] = useState<Record<string, boolean>>({});

  function save(fieldKey: string, fieldValue: string | null) {
    setSaving((s) => ({ ...s, [fieldKey]: true }));
    action({ projectId, templateId, sectionIndex, structuredField: { fieldKey, fieldValue } }).finally(() => {
      setSaving((s) => ({ ...s, [fieldKey]: false }));
      setDirty((d) => ({ ...d, [fieldKey]: false }));
    });
  }

  return (
    <div className="space-y-2.5">
      {fields.map((f) => (
        <div key={f.key}>
          <p className="text-[11px] leading-snug text-pine-700">{f.label}</p>
          {f.type === "date_text" ? (
            <input
              type="text"
              value={local[f.key] ?? ""}
              placeholder="DD-MMM-YYYY"
              onChange={(e) => {
                setLocal((v) => ({ ...v, [f.key]: e.target.value }));
                setDirty((d) => ({ ...d, [f.key]: true }));
              }}
              onBlur={() => {
                if (dirty[f.key]) save(f.key, local[f.key]?.trim() || null);
              }}
              className="mt-1 w-full rounded-md border border-line bg-white px-2 py-1 font-mono text-[12px]"
            />
          ) : (
            <div className="mt-1 flex gap-1.5">
              {(["yes", "no"] as const).map((opt) => {
                const selected = local[f.key] === opt;
                return (
                  <button
                    key={opt}
                    type="button"
                    onClick={() => {
                      setLocal((v) => ({ ...v, [f.key]: opt }));
                      save(f.key, opt);
                    }}
                    className={
                      "rounded-md border px-2.5 py-1 text-[11.5px] font-semibold capitalize " +
                      (selected ? "border-sage-300 bg-sage-50 text-sage-700" : "border-line text-muted hover:bg-cream")
                    }
                  >
                    {opt}
                  </button>
                );
              })}
            </div>
          )}
          {saving[f.key] && <p className="mt-0.5 text-[10px] text-faint">saving…</p>}
        </div>
      ))}
    </div>
  );
}
