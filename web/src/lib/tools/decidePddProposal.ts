import "server-only";
import { audit, fail, ok, requireDbMode, type ToolContext, type ToolResult } from "./context";
import { approvalComment } from "../pdd/proposals";
import { isSystemNote } from "../pdd/draftPlan";

// The table filling's and the drafting's share of the page's 120s limit.
const FORMS_BUDGET_MS = 40_000;

/**
 * The founder's click on a proposed PDD change. Approving turns it into his own comment on the section - highest
 * authority, kept as a standing instruction - and has Rebeka apply it at once. Only a person can decide.
 */
export async function decidePddProposal(
  ctx: ToolContext,
  input: { proposalId: string; decision: "approve" | "reject" },
): Promise<ToolResult<{ applied: boolean; message: string }>> {
  const guard = requireDbMode("decidePddProposal");
  if (guard) return guard;
  if (ctx.actorKind !== "human") return fail("decidePddProposal: only a person can approve or reject a PDD change.");
  if (input.decision !== "approve" && input.decision !== "reject") return fail("decidePddProposal: approve or reject.");

  const { query } = await import("../db");
  // Claimed first, so a double click can't apply it twice.
  const claimed = await query<{
    project_id: string;
    template_id: string;
    section_index: number;
    section_label: string;
    change_summary: string;
    evidence: string | null;
    payload: { saasFarmIds?: string[] };
  }>(
    `UPDATE mrv.pdd_update_proposals SET status = $2, decided_at = now(), decided_by = $3
      WHERE proposal_id = $1 AND status = 'pending'
      RETURNING project_id, template_id, section_index, section_label, change_summary, evidence, payload`,
    [input.proposalId, input.decision === "approve" ? "applied" : "rejected", ctx.actor],
  );
  if (!claimed.length) return fail("This proposal was already decided.");
  const p = claimed[0];
  await audit(ctx, "decide_pdd_proposal", { type: "pdd_update_proposal", id: input.proposalId }, {
    projectId: p.project_id,
    sectionIndex: p.section_index,
    decision: input.decision,
  });
  if (input.decision === "reject") return ok({ applied: false, message: "Rejected - the PDD is unchanged." });

  const reopen = () =>
    query(`UPDATE mrv.pdd_update_proposals SET status = 'pending', decided_at = NULL, decided_by = NULL WHERE proposal_id = $1`, [
      input.proposalId,
    ]);

  if (p.payload.saasFarmIds?.length) {
    const projects = await query<{ name: string; country: string }>(`SELECT name, country FROM mrv.projects WHERE project_id = $1`, [p.project_id]);
    const { importSaasProjectFarms } = await import("./importSaasProjectFarms");
    const imported = await importSaasProjectFarms(ctx, {
      projectId: p.project_id,
      projectName: projects[0]?.name ?? p.project_id,
      country: projects[0]?.country ?? "",
      saasFarmIds: p.payload.saasFarmIds,
    });
    if (!imported.ok) {
      await reopen();
      return fail(`Could not import the farm(s): ${imported.error}`);
    }
  }

  const section = await query<{ review_comment: string | null }>(
    `SELECT review_comment FROM mrv.pdd_section_status WHERE project_id = $1 AND template_id = $2 AND section_index = $3`,
    [p.project_id, p.template_id, p.section_index],
  );
  if (!section.length) {
    await reopen();
    return fail("This section no longer exists.");
  }
  const pending = section[0].review_comment;
  await query(
    `UPDATE mrv.pdd_section_status SET review_comment = $4, updated_by = $5
      WHERE project_id = $1 AND template_id = $2 AND section_index = $3`,
    [p.project_id, p.template_id, p.section_index, approvalComment(p.change_summary, p.evidence, pending && !isSystemNote(pending) ? pending : null), ctx.actor],
  );

  const rebeka: ToolContext = { actor: "rebeka", actorKind: "agent" };
  const { listPddSectionStatus, chapterTitleForSectionIndex } = await import("../pdd/sectionStatus");
  const { fillPddForms } = await import("./fillPddForms");
  const { draftPddChapterContent } = await import("./draftPddChapterContent");
  await fillPddForms(rebeka, { projectId: p.project_id, onlySectionIndices: [p.section_index], timeBudgetMs: FORMS_BUDGET_MS });
  const sections = await listPddSectionStatus(query, p.project_id);
  const chapter = sections ? chapterTitleForSectionIndex(sections.rows, p.section_index) : null;
  const drafted = chapter
    ? await draftPddChapterContent(rebeka, { projectId: p.project_id, chapterTitles: [chapter], onlySectionIndices: [p.section_index] })
    : null;
  const done = Boolean(drafted?.ok && drafted.data.sections.some((s) => s.outcome === "drafted"));

  return ok({
    applied: done,
    message: done
      ? `Approved - ${p.section_label} was updated.`
      : `Approved and saved as your comment on ${p.section_label}; Rebeka will apply it on the next run.`,
  });
}
