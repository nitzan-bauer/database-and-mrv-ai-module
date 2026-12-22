import "server-only";
import type { ToolContext } from "../../tools/context";
import type { ScheduledTaskOutcome } from "../scheduledTaskRegistry";
import { TARGET_PROJECT_ID } from "./constants";
import { planCommentRedraft } from "../../pdd/draftPlan";

export const TASK_KEY = "rebeka_weekly_pdd_development_scan";

/**
 * Weekly PDD Development scan (Nitzan's own spec, live this session):
 * scan the PDD Development interface for updates/comments and update the
 * PDD accordingly. "Comments" here is real, already-built structure —
 * mrv.pdd_section_status.review_comment (0067), Nitzan's own notes to
 * Rebeka about a drafted section, human-only to write. Exactly the
 * sections carrying a comment are redrafted (2026-11-30). A redraft
 * clears the comment, so one is never handled twice, and one this run
 * had no time for is still there for the next. Before that, the scan
 * redrafted the first few sections of the commented chapter, which
 * could miss the commented one altogether. A note can be about a table or a checkbox, so those cells of the
 * commented sections are filled again first (values a person saved stay).
 *
 * Second trigger (2026-11-02): reference material the agent has newly learned
 * (kind 'protocol', source 'reference_library' — the methodology's Corrections
 * & Clarifications and the like, stored by referenceIngest.ts) since the last
 * scan. Since 2026-12-22 it changes nothing by itself: the sections those rules
 * affect are proposed to the founder, who approves each one (proposePddUpdates).
 * A manual run can force it with taskParams.applyReferenceLibrary = "true" and
 * change the per-run cap on proposals with taskParams.maxSections.
 */

// Chapters of the VCS PDD template that VM0042's rules (baseline per eligibility area, additionality,
// quantification units, leakage) bear on.
const REFERENCE_AFFECTED_CHAPTERS = [
  "Application of Methodology",
  "Quantification of Estimated Reductions and Removals",
];
const DEFAULT_MAX_PROPOSALS = 4;

// No new section is started after these, so the last one still ends inside the 240s scheduled-task limit.
const COMMENT_BUDGET_MS = 120_000;
// The table filling's share of the comment budget; it comes first because drafting clears the note.
const FORMS_BUDGET_MS = 40_000;
export async function runWeeklyPddDevelopmentScan(ctx: ToolContext): Promise<ScheduledTaskOutcome> {
  const { query } = await import("../../db");
  const { listPddSectionStatus, chapterTitleForSectionIndex, computeSectionNumbers } = await import("../../pdd/sectionStatus");
  const { draftPddChapterContent } = await import("../../tools/draftPddChapterContent");
  const { finishScheduledTask } = await import("../../reports/scheduledTaskReport");
  const { proposePddUpdates, proposalParagraphs } = await import("../../tools/proposePddUpdates");

  const own = await query<{ last_run_at: string | Date | null }>(
    `SELECT last_run_at FROM mrv.scheduled_tasks WHERE task_key = $1`,
    [TASK_KEY],
  );
  // node-postgres hands back a timestamptz column as a native Date, not a
  // string (confirmed live in biweeklyNewFarmerCheck.ts's identical
  // pattern — the raw value broke a URL query there). Only worked here
  // on this task's first-ever run because last_run_at was still null,
  // taking the string-literal fallback — new Date(x) is a no-op for an
  // already-Date x, so both the null case and a real Date are safe now.
  const since = new Date(own[0]?.last_run_at ?? "1970-01-01T00:00:00Z").toISOString();

  const sectionStatus = await listPddSectionStatus(query, TARGET_PROJECT_ID);
  if (!sectionStatus) {
    return { ok: false, detail: "weekly PDD Development scan: no PDD template registered yet." };
  }

  const startedAt = Date.now();
  const { redraft: commented, needsPerson } = planCommentRedraft(sectionStatus.rows);
  const numbers = computeSectionNumbers(sectionStatus.rows);
  const label = (r: { sectionIndex: number; sectionTitle: string }) => `${numbers[r.sectionIndex]} "${r.sectionTitle}"`;
  const chapterOf = (index: number) => chapterTitleForSectionIndex(sectionStatus.rows, index);

  const paragraphs: string[] = [];
  let redraftedCount = 0;

  const newReference = await query<{ n: string }>(
    `SELECT count(*)::text n FROM mrv.agent_memory
      WHERE kind = 'protocol' AND metadata->>'source' = 'reference_library' AND created_at > $1`,
    [since],
  );
  const newReferencePieces = Number(newReference[0]?.n ?? 0);
  const applyReference = newReferencePieces > 0 || ctx.taskParams?.applyReferenceLibrary === "true";
  const maxSectionsParam = Number(ctx.taskParams?.maxSections);
  const maxProposals = Number.isInteger(maxSectionsParam) && maxSectionsParam > 0 ? maxSectionsParam : DEFAULT_MAX_PROPOSALS;

  /** One drafting pass over exactly these sections, reported in the founder's own terms. */
  const draftSections = async (indices: number[], titles: string[], limits: { timeBudgetMs: number }) => {
    const result = await draftPddChapterContent(ctx, {
      projectId: TARGET_PROJECT_ID,
      chapterTitles: titles,
      onlySectionIndices: indices,
      ...limits,
    });
    if (!result.ok) {
      paragraphs.push(`Could not run the drafting pass: ${result.error}`);
      return;
    }
    const drafted = result.data.sections.filter((s) => s.outcome === "drafted");
    redraftedCount += drafted.length;
    paragraphs.push(
      drafted.length
        ? `Redrafted ${drafted.length} section(s): ${drafted.map(label).join("; ")}. Any approval on them was cleared.`
        : "No section was redrafted in this pass.",
    );
    const errors = result.data.sections.filter((s) => s.outcome === "error");
    if (errors.length) {
      paragraphs.push(`Failed: ${errors.map((s) => `${label(s)} (${s.detail})`).join("; ")}. Their notes are kept for the next run.`);
    }
  };

  async function fillTables(indices: number[]) {
    const { fillPddForms } = await import("../../tools/fillPddForms");
    const result = await fillPddForms(ctx, {
      projectId: TARGET_PROJECT_ID,
      onlySectionIndices: indices,
      timeBudgetMs: FORMS_BUDGET_MS,
    });
    if (!result.ok) paragraphs.push(`Could not fill the tables: ${result.error}`);
    else if (result.data.filled || result.data.errors.length) {
      paragraphs.push(
        `Table cells and checkboxes filled in these sections: ${result.data.filled}.` +
          (result.data.errors.length ? ` Failed: ${result.data.errors.join("; ")}.` : ""),
      );
    }
  }

  if (!commented.length) {
    paragraphs.push("Review comments: none waiting. This says nothing about whether the draft changed — see below.");
  } else {
    paragraphs.push(`${commented.length} section(s) with a comment waiting:`);
    for (const r of commented) paragraphs.push(`- ${label(r)}: ${r.reviewComment}`);
    const titles = [...new Set(commented.map((r) => chapterOf(r.sectionIndex)).filter((t): t is string => Boolean(t)))];
    await fillTables([...commented, ...needsPerson].map((r) => r.sectionIndex));
    await draftSections(commented.map((r) => r.sectionIndex), titles, {
      timeBudgetMs: Math.max(0, COMMENT_BUDGET_MS - (Date.now() - startedAt)),
    });
  }

  if (needsPerson.length) {
    paragraphs.push(
      `Notes on sections Rebeka cannot redraft — these need your edit: ${needsPerson.map(label).join("; ")}.`,
    );
  }

  if (applyReference) {
    paragraphs.push(
      newReferencePieces > 0
        ? `${newReferencePieces} new piece(s) of reference material learned since the last scan.`
        : "Checking the PDD against the reference material (run on request).",
    );
    const material = await query<{ content: string }>(
      `SELECT content FROM mrv.agent_memory
        WHERE kind = 'protocol' AND metadata->>'source' = 'reference_library' AND created_at > $1
        ORDER BY created_at DESC LIMIT 12`,
      [ctx.taskParams?.applyReferenceLibrary === "true" ? "1970-01-01T00:00:00Z" : since],
    );
    const affected = sectionStatus.rows
      .filter((r) => REFERENCE_AFFECTED_CHAPTERS.includes(chapterOf(r.sectionIndex) ?? ""))
      .map((r) => r.sectionIndex);
    paragraphs.push(
      ...proposalParagraphs(
        await proposePddUpdates(ctx, {
          projectId: TARGET_PROJECT_ID,
          findings: material.map((m) => m.content.slice(0, 1000)).join("\n\n"),
          sourceTask: TASK_KEY,
          onlySectionIndices: affected,
          maxProposals,
        }),
      ),
    );
  }

  // Lead with what actually happened to the PDD, so a report about "no new comments" is never read as "nothing changed".
  paragraphs.unshift(
    redraftedCount
      ? `Summary: ${redraftedCount} PDD section(s) were redrafted because of your comments. The previous versions are kept in each section's history.`
      : "Summary: no PDD section was redrafted this scan.",
  );

  const outcome = await finishScheduledTask(ctx, {
    taskKey: TASK_KEY,
    projectId: TARGET_PROJECT_ID,
    subject: `PDD Development scan — ${new Date().toISOString().slice(0, 10)}`,
    bodyParagraphs: paragraphs,
    memoryKind: "pdd_development_scan",
  });

  return { ok: outcome.ok, detail: `${outcome.detail} (${commented.length} commented section(s), ${newReferencePieces} new reference piece(s), ${redraftedCount} redrafted.)` };
}
