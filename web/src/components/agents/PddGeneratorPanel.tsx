"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import type { ToolResult } from "@/lib/tools/context";
import type { PddGeneratorPhase, PddGeneratorPipelineResult, PddGeneratorStepResult } from "@/lib/tools/runPddGeneratorPipeline";

/**
 * "PDD GENERATOR" — Nitzan's own spec: research (local precedent + live Verra
 * registry), Rebeka filling the tables and checkboxes and drafting every chapter
 * from the questionnaire's answers, the live PDD Doc, a PDF export, an email to Nitzan and a memory write. Active once
 * every question is answered.
 *
 * A full run takes several minutes and a serverless request is cut at 60s, so
 * the page drives it: research, then the tables and the drafting, each in short
 * batches until nothing remains, then publish. Drafts already written since the latest answer change
 * are not redrafted, so an interrupted run continues where it stopped.
 */
export function PddGeneratorPanel({
  projectId,
  pendingCount,
  lastRunAt,
  action,
}: {
  projectId: string;
  pendingCount: number;
  lastRunAt: string | null;
  action: (input: { projectId: string; phase: PddGeneratorPhase }) => Promise<ToolResult<PddGeneratorPipelineResult>>;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [steps, setSteps] = useState<PddGeneratorStepResult[]>([]);
  const [done, setDone] = useState<PddGeneratorPipelineResult | null>(null);

  function run() {
    start(async () => {
      setError(null);
      setSteps([]);
      setDone(null);
      const call = async (phase: PddGeneratorPhase) => {
        const res = await action({ projectId, phase });
        if (!res.ok) throw new Error(res.error);
        return res.data;
      };
      try {
        setProgress("Researching precedents and the Verra registry…");
        setSteps((await call("research")).steps);

        // A table group that keeps failing must not block the document: its cells stay empty and are listed.
        let filledTotal = 0;
        for (;;) {
          setProgress(`Rebeka is filling the tables… ${filledTotal} cells filled so far. Keep this page open.`);
          const batch = await call("forms");
          filledTotal += batch.filled;
          const failed = batch.steps.find((s) => !s.ok);
          if (batch.remaining === 0 || batch.groupsDone === 0) {
            setSteps((prev) => [
              ...prev,
              failed ?? { step: "fill_pdd_tables", ok: true, detail: `${filledTotal} cells filled` },
            ]);
            break;
          }
          setProgress(`Rebeka is filling the tables… ${filledTotal} filled, ${batch.remaining} groups left. Keep this page open.`);
        }

        let draftedTotal = 0;
        for (;;) {
          setProgress(`Rebeka is drafting… ${draftedTotal} sections written so far. Keep this page open.`);
          const batch = await call("draft");
          draftedTotal += batch.drafted;
          if (batch.remaining === 0) break;
          if (batch.drafted === 0) {
            const why = batch.steps.find((s) => !s.ok)?.detail;
            throw new Error(`Drafting stopped with ${batch.remaining} sections left${why ? `: ${why}` : ""}.`);
          }
          setProgress(`Rebeka is drafting… ${draftedTotal} written, ${batch.remaining} left. Keep this page open.`);
        }
        setSteps((prev) => [...prev, { step: "draft_pdd_chapter_content", ok: true, detail: `${draftedTotal} sections drafted` }]);

        setProgress("Updating the PDD Google Doc, exporting the PDF and emailing it…");
        const published = await call("publish");
        setSteps((prev) => [...prev, ...published.steps]);
        setDone(published);
        router.refresh();
      } catch (e) {
        setError(
          `${e instanceof Error ? e.message : String(e)} Press Run PDD Generator again to continue from where it stopped.`,
        );
      } finally {
        setProgress(null);
      }
    });
  }

  const disabled = pending || pendingCount > 0;

  return (
    <div className="mb-4 rounded-xl border-2 border-pine-300 bg-pine-50/40 p-4">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h3 className="text-[14px] font-bold text-pine-700">PDD Generator</h3>
          <p className="mt-1 max-w-2xl text-[11.5px] text-faint">
            Research, Rebeka filling the tables and drafting from your answers, the live PDD Doc, a PDF export, and an email to you — in one
            run of several minutes. You can edit an answer and run it again at any time.
          </p>
          {lastRunAt && <p className="mt-1 text-[11.5px] text-sage-700">Last run: {new Date(lastRunAt).toLocaleString()}</p>}
          {pendingCount > 0 && (
            <p className="mt-1 text-[11.5px] font-semibold text-earth-600">
              {pendingCount} question{pendingCount === 1 ? "" : "s"} still pending above — answer them all to enable this.
            </p>
          )}
        </div>
        <button
          type="button"
          onClick={run}
          disabled={disabled}
          className="shrink-0 rounded-lg bg-pine-700 px-4 py-2 text-[13px] font-bold text-white transition-colors hover:bg-pine-800 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {pending ? "Running…" : "Run PDD Generator"}
        </button>
      </div>

      {progress && <p className="mt-3 text-[12px] text-pine-700">{progress}</p>}
      {error && <p className="mt-3 text-[12px] text-danger">{error}</p>}
      {steps.length > 0 && (
        <div className="mt-3 space-y-1 rounded-lg border border-line bg-white p-3">
          {steps.map((s, i) => (
            <div key={i} className="flex items-baseline gap-2 text-[12px]">
              <span className={s.ok ? "text-sage-700" : "text-danger"}>{s.ok ? "✓" : "✗"}</span>
              <span className="font-mono text-[11px] text-pine-700">{s.step}</span>
              <span className="text-faint">{s.detail}</span>
            </div>
          ))}
          {done && (
            <div className="mt-2 flex flex-wrap gap-3 border-t border-line pt-2">
              {done.pddDocUrl && (
                <a href={done.pddDocUrl} target="_blank" rel="noopener noreferrer" className="text-[12px] font-semibold text-sage-700 hover:underline">
                  PDD Doc ↗
                </a>
              )}
              {done.emailedTo && <span className="text-[12px] text-faint">emailed to {done.emailedTo}</span>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
