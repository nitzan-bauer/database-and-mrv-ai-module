import "server-only";
import type { ToolContext } from "../../tools/context";
import type { ScheduledTaskOutcome } from "../scheduledTaskRegistry";
import { TARGET_PROJECT_ID } from "./constants";

export const TASK_KEY = "rebeka_biweekly_new_farmer_check";

/**
 * Biweekly new-farmer check (Nitzan's own spec): every farm that registers in
 * the marketplace should reach the PDD. Since 2026-12-22 it only reports and
 * proposes: approving a farm (decidePddProposal) imports it into mrv.farms and
 * redrafts the participants section. Only emails when it actually found
 * something new — Nitzan's own spec for this one task, unlike the other 4.
 */
export async function runBiweeklyNewFarmerCheck(ctx: ToolContext): Promise<ScheduledTaskOutcome> {
  const { query } = await import("../../db");
  const { listSaasFarmsSince } = await import("../../saas/saasClient");
  const { PDD_DEVELOPMENT_URL } = await import("../../tools/proposePddUpdates");
  const { listPddSectionStatus, computeSectionNumbers } = await import("../../pdd/sectionStatus");
  const { finishScheduledTask } = await import("../../reports/scheduledTaskReport");

  const own = await query<{ last_run_at: string | Date | null; created_at: string | Date }>(
    `SELECT last_run_at, created_at FROM mrv.scheduled_tasks WHERE task_key = $1`,
    [TASK_KEY],
  );
  // node-postgres returns a timestamptz column as a native Date, not a
  // string (confirmed live: this exact value, unconverted, produced
  // "Thu Aug 20 2026 05:58:28 GMT+0000 (...)" in the SaaS REST query URL
  // instead of ISO, and Postgres rejected it outright). new Date(x) is a
  // no-op for an already-Date x, so this is safe regardless of which
  // shape pg actually handed back.
  const since = new Date(own[0]?.last_run_at ?? own[0]?.created_at ?? "1970-01-01T00:00:00Z").toISOString();

  let newFarms;
  try {
    newFarms = await listSaasFarmsSince(since);
  } catch (e) {
    return { ok: false, detail: `biweekly new-farmer check: could not reach the SaaS database — ${e instanceof Error ? e.message : e}` };
  }

  if (!newFarms.length) {
    const outcome = await finishScheduledTask(ctx, {
      taskKey: TASK_KEY,
      projectId: TARGET_PROJECT_ID,
      subject: `New-farmer check — ${new Date().toISOString().slice(0, 10)}`,
      bodyParagraphs: [`Checked the SaaS marketplace for farms registered since ${since.slice(0, 10)} — none found.`],
      memoryKind: "new_farmer_check",
      sendEmail: false,
    });
    return outcome;
  }

  // A new farm joins the PDD only once the founder approves it: nothing is imported or redrafted here.
  const paragraphs: string[] = [
    `${newFarms.length} new farm(s) registered in the CarboNature marketplace: ${newFarms.map((f) => f.farm_name).join(", ")}.`,
  ];
  let proposedCount = 0;

  const sectionStatus = await listPddSectionStatus(query, TARGET_PROJECT_ID);
  const participants = sectionStatus?.rows.find((r) => /participant/i.test(r.sectionTitle) && (r.draftedText || r.inputText));
  const target = participants ?? sectionStatus?.rows.find((r) => r.draftedText || r.inputText);
  if (sectionStatus && target) {
    const numbers = computeSectionNumbers(sectionStatus.rows);
    for (const farm of newFarms) {
      await query(
        `INSERT INTO mrv.pdd_update_proposals
           (project_id, template_id, section_index, section_label, change_summary, evidence, source_task, payload)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)`,
        [
          TARGET_PROJECT_ID,
          sectionStatus.templateId,
          target.sectionIndex,
          `${numbers[target.sectionIndex]} "${target.sectionTitle}"`,
          `Add the farm ${farm.farm_name} to the project and to the list of participating farms.`,
          "Registered in the CarboNature marketplace",
          TASK_KEY,
          JSON.stringify({ saasFarmIds: [farm.id] }),
        ],
      );
      proposedCount++;
    }
    paragraphs.push(`Nothing was added or changed. Approve each farm at ${PDD_DEVELOPMENT_URL}`);
  } else {
    paragraphs.push("Nothing was added or changed: the PDD has no drafted section to propose the update on yet.");
  }

  const outcome = await finishScheduledTask(ctx, {
    taskKey: TASK_KEY,
    projectId: TARGET_PROJECT_ID,
    subject: `New-farmer check — ${new Date().toISOString().slice(0, 10)}`,
    bodyParagraphs: paragraphs,
    memoryKind: "new_farmer_check",
    sendEmail: true,
  });

  return { ok: outcome.ok, detail: `${outcome.detail} (${newFarms.length} new farm(s), PDD updates proposed: ${proposedCount}.)` };
}
