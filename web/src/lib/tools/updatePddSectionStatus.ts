import "server-only";
import { audit, checkPolicy, fail, ok, requireDbMode, type ToolContext, type ToolResult } from "./context";
import { afterMissingInputsAnswer, commentAfterApprovalChange, isSystemNote, REAPPLY_INSTRUCTIONS_NOTE } from "../pdd/draftPlan";

export interface UpdatedPddSectionStatus {
  statusId: string;
  sectionIndex: number;
  status: "pending" | "answered" | "skipped" | "drafted";
  reviewComment: string | null;
  devApproved: boolean;
}

/**
 * One row of the structured PDD questionnaire (0053) — answer, skip, or
 * reset a section. input_text is the human's own word standing behind a
 * claim; a model call is not that, no matter what status is requested —
 * confirmed live as a real incident: an earlier agent run wrote a
 * fabricated multi-year tonnage table into input_text under status
 * 'pending', mislabeled inline as "as directed by the project proponent",
 * which draftPddChapterContent then legitimately (by its own rules) used
 * as grounding and turned into prose Nitzan never said. The 'auto' tool
 * policy only ever gated *whether* an agent could call this tool, not
 * *which field* it could touch — this closes that gap at the only place
 * it can be closed for certain, not by trusting every future caller's
 * policy row.
 */
export async function updatePddSectionStatus(
  ctx: ToolContext,
  input: {
    projectId: string;
    templateId: string;
    sectionIndex: number;
    status?: "pending" | "answered" | "skipped";
    inputText?: string;
    /**
     * PDD Development's "answers to the missing inputs" box. Saved as input_text without changing status, so
     * Rebeka's draft stays the section and she works the answer into it — unlike status 'answered', where
     * input_text IS the section.
     */
    missingInputsAnswer?: string;
    /** PDD Development interface (0067): Nitzan's comments/tasks to Rebeka on the drafted answer. Omit to leave unchanged. */
    reviewComment?: string;
    /** The applied comments binding on this section (0132). Editing them asks for a redraft. Omit to leave unchanged. */
    founderInstructions?: string;
    /** PDD Development interface (0067): approve this section's drafted answer. Omit to leave unchanged. */
    devApproved?: boolean;
    /**
     * One table cell or checkbox of this section (a field id from
     * src/lib/pdd/formFields.generated.json), e.g. {fieldKey: "t14.r0c1",
     * fieldValue: "15-Mar-2025"}. Saving it leaves the section's text,
     * approval and note as they are.
     */
    structuredField?: { fieldKey: string; fieldValue: string | null };
  },
): Promise<ToolResult<UpdatedPddSectionStatus>> {
  const guard = requireDbMode("updatePddSectionStatus");
  if (guard) return guard;

  if (ctx.actorKind !== "human") {
    return fail(
      "updatePddSectionStatus: input_text/review_comment/dev_approved/structuredField are a human's own confirmed " +
        "word — an agent cannot write them, under any status. Use draft_pdd_chapter_content to propose drafted_text instead.",
    );
  }

  const policy = await checkPolicy("update_pdd_section_status", ctx);
  if (!policy.allowed) return fail(policy.reason!, true);

  if (input.status !== undefined && !["pending", "answered", "skipped"].includes(input.status)) {
    return fail("updatePddSectionStatus: status must be pending, answered, or skipped.");
  }
  if (input.missingInputsAnswer !== undefined && input.status !== undefined) {
    return fail("updatePddSectionStatus: pass either status/inputText or missingInputsAnswer, not both.");
  }
  if (
    input.status === undefined &&
    input.missingInputsAnswer === undefined &&
    input.reviewComment === undefined &&
    input.devApproved === undefined &&
    input.founderInstructions === undefined &&
    input.structuredField === undefined
  ) {
    return fail("updatePddSectionStatus: nothing to update — pass status, reviewComment, devApproved, or structuredField.");
  }

  // Only the fields actually passed get written — status/inputText (the SEED
  // questionnaire's own pair, always sent together by that UI) and
  // reviewComment/devApproved (the PDD Development interface's own fields,
  // sent independently) must not clobber each other when only one caller
  // is actually editing a section at a time.
  const sets: string[] = [];
  const values: unknown[] = [];
  let i = 3; // $1 projectId, $2 templateId, $3 sectionIndex are fixed below
  if (input.status !== undefined) {
    sets.push(`status = $${++i}`);
    values.push(input.status);
    sets.push(`input_text = $${++i}`);
    values.push(input.inputText ?? null);
  }
  if (input.reviewComment !== undefined) {
    sets.push(`review_comment = $${++i}`);
    values.push(input.reviewComment);
  }
  if (input.devApproved !== undefined) {
    sets.push(`dev_approved = $${++i}`);
    values.push(input.devApproved);
  }
  const { query } = await import("../db");

  if (input.structuredField) {
    const { FIELDS_BY_SECTION } = await import("../pdd/formData");
    const known = FIELDS_BY_SECTION[input.sectionIndex]?.some((f) => f.id === input.structuredField!.fieldKey);
    if (!known) return fail("updatePddSectionStatus: this section has no such table field.");
  }

  if (input.missingInputsAnswer !== undefined) {
    sets.push(`input_text = $${++i}`);
    values.push(input.missingInputsAnswer.trim() || null);
    const previous = await query<{
      status: "pending" | "answered" | "skipped" | "drafted";
      review_comment: string | null;
      guidance: string | null;
    }>(
      `SELECT s.status, s.review_comment, t.structure -> s.section_index ->> 'body' AS guidance
         FROM mrv.pdd_section_status s JOIN mrv.pdd_templates t USING (template_id)
        WHERE s.project_id = $1 AND s.template_id = $2 AND s.section_index = $3`,
      [input.projectId, input.templateId, input.sectionIndex],
    );
    const change = previous.length
      ? afterMissingInputsAnswer(
          {
            status: previous[0].status,
            reviewComment: previous[0].review_comment,
            hasGuidance: Boolean(previous[0].guidance?.trim()),
          },
          input.missingInputsAnswer,
        )
      : {};
    if (change.status) {
      sets.push(`status = $${++i}`);
      values.push(change.status);
    }
    if (change.reviewComment !== undefined && input.reviewComment === undefined) {
      sets.push(`review_comment = $${++i}`);
      values.push(change.reviewComment);
    }
  }

  if (input.founderInstructions !== undefined) {
    const instructions = input.founderInstructions.trim();
    sets.push(`founder_instructions = $${++i}`);
    values.push(instructions || null);
    const previous = await query<{ review_comment: string | null }>(
      `SELECT review_comment FROM mrv.pdd_section_status WHERE project_id = $1 AND template_id = $2 AND section_index = $3`,
      [input.projectId, input.templateId, input.sectionIndex],
    );
    const pending = previous[0]?.review_comment?.trim() ?? "";
    // A comment already waiting gets the section redrafted anyway, with the edited instructions.
    if (!pending || isSystemNote(pending)) {
      sets.push(`review_comment = $${++i}`);
      values.push(instructions ? REAPPLY_INSTRUCTIONS_NOTE : null);
    }
  }

  // Withdrawing an approval must get the section redrafted on the next run (see commentAfterApprovalChange).
  // Skipped when this call carries its own comment. input.reviewComment stays untouched, so the note is
  // recorded as a 'rejected' signal below, not as a correction the founder wrote.
  if (input.devApproved !== undefined && input.reviewComment === undefined && input.founderInstructions === undefined) {
    const previous = await query<{ dev_approved: boolean; review_comment: string | null }>(
      `SELECT dev_approved, review_comment FROM mrv.pdd_section_status
        WHERE project_id = $1 AND template_id = $2 AND section_index = $3`,
      [input.projectId, input.templateId, input.sectionIndex],
    );
    const comment = previous.length
      ? commentAfterApprovalChange(
          { devApproved: previous[0].dev_approved, reviewComment: previous[0].review_comment },
          input.devApproved,
        )
      : undefined;
    if (comment !== undefined) {
      sets.push(`review_comment = $${++i}`);
      values.push(comment);
    }
  }

  // A table cell is stored on its own row: touching the section too would date its text as newer than it is.
  const sectionChanged = sets.length > 0;
  if (sectionChanged) {
    sets.push(`updated_by = $${++i}`);
    values.push(ctx.actor);
  }

  const rows = await query<{
    status_id: string;
    status: "pending" | "answered" | "skipped" | "drafted";
    review_comment: string | null;
    dev_approved: boolean;
    section_title: string;
    drafted_text: string | null;
  }>(
    sectionChanged
      ? `UPDATE mrv.pdd_section_status
            SET ${sets.join(", ")}
          WHERE project_id = $1 AND template_id = $2 AND section_index = $3
          RETURNING status_id, status, review_comment, dev_approved, section_title, drafted_text`
      : `SELECT status_id, status, review_comment, dev_approved, section_title, drafted_text
           FROM mrv.pdd_section_status
          WHERE project_id = $1 AND template_id = $2 AND section_index = $3`,
    [input.projectId, input.templateId, input.sectionIndex, ...values],
  );
  if (!rows.length) return fail("updatePddSectionStatus: no such section — it may need seeding first (open the questionnaire page once).");

  if (input.structuredField) {
    const { saveStructuredFieldValue } = await import("../pdd/structuredFields");
    await saveStructuredFieldValue(query, {
      statusId: rows[0].status_id,
      fieldKey: input.structuredField.fieldKey,
      fieldValue: input.structuredField.fieldValue,
      updatedBy: ctx.actor,
    });
  }

  await audit(ctx, "update_pdd_section_status", { type: "pdd_section_status", id: rows[0].status_id }, {
    projectId: input.projectId,
    sectionIndex: input.sectionIndex,
    status: input.status,
    reviewCommentChanged: input.reviewComment !== undefined,
    devApprovedChanged: input.devApproved !== undefined,
    structuredFieldKey: input.structuredField?.fieldKey ?? null,
  });

  // The generic learning-signal table (0078) alongside the existing
  // dev_approved flag. Until now only 'approved' was ever recorded — the
  // much stronger 'corrected'/'rejected' signals were silently dropped,
  // even though recallLessons (lessonMemory.ts) now reads them. A real
  // reviewComment is a correction (it carries the actual substance of
  // what was wrong); an explicit devApproved:false with no comment this
  // same call is a bare rejection.
  if (input.reviewComment !== undefined && input.reviewComment.trim()) {
    const { recordAgentFeedback } = await import("./recordAgentFeedback");
    await recordAgentFeedback(ctx, {
      agentId: "rebeka",
      actionName: "draft_pdd_chapter_content",
      targetType: "pdd_section_status",
      targetId: rows[0].status_id,
      verdict: "corrected",
      correctionText: input.reviewComment.trim(),
    });

    // Stage 4 (generic finding -> lesson trigger): a lesson synthesized
    // right now, from the actual diff (what was drafted vs. what was
    // wrong with it) — not the generic per-run summary
    // draftPddChapterContent's own recordLesson call produces at the end
    // of a whole drafting pass. This is a stronger, more specific signal:
    // it fires the moment a human corrects something, grounded in the
    // real text, not "N sections drafted, no errors".
    if (rows[0].drafted_text?.trim()) {
      const { recordLesson } = await import("../agent/lessonMemory");
      await recordLesson(
        { actor: "rebeka", actorKind: "agent" },
        {
          agentId: "rebeka",
          actionName: "draft_pdd_chapter_content",
          projectId: input.projectId,
          domain: "mrv",
          outcomeSummary:
            `Section "${rows[0].section_title}" was corrected by a human reviewer.\n` +
            `What was drafted:\n${rows[0].drafted_text.trim().slice(0, 1500)}\n\n` +
            `The correction:\n${input.reviewComment.trim()}`,
        },
      );
    }
  } else if (input.devApproved === true) {
    const { recordAgentFeedback } = await import("./recordAgentFeedback");
    await recordAgentFeedback(ctx, {
      agentId: "rebeka",
      actionName: "draft_pdd_chapter_content",
      targetType: "pdd_section_status",
      targetId: rows[0].status_id,
      verdict: "approved",
    });
  } else if (input.devApproved === false) {
    const { recordAgentFeedback } = await import("./recordAgentFeedback");
    await recordAgentFeedback(ctx, {
      agentId: "rebeka",
      actionName: "draft_pdd_chapter_content",
      targetType: "pdd_section_status",
      targetId: rows[0].status_id,
      verdict: "rejected",
    });
  }

  return ok({
    statusId: rows[0].status_id,
    sectionIndex: input.sectionIndex,
    status: rows[0].status,
    reviewComment: rows[0].review_comment,
    devApproved: rows[0].dev_approved,
  });
}
