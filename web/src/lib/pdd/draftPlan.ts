/**
 * The pure decisions behind a PDD drafting pass — which sections still need a draft, and how the
 * founder's SEED answers are put in front of the model. Kept free of server imports so it is testable.
 */
export interface DraftPlanRow {
  sectionLevel: number;
  status: "pending" | "answered" | "skipped" | "drafted";
  updatedAt: string | Date;
  reviewComment: string | null;
  devApproved: boolean;
}

/** Left on a section whose approval was withdrawn without a comment, so the next run redrafts it. */
export const REDRAFT_AFTER_UNAPPROVE_NOTE =
  "Approval withdrawn - redraft this section from the current questionnaire answers.";

/** Left on a section whose standing instructions the founder edited, so the next run brings the text in line. */
export const REAPPLY_INSTRUCTIONS_NOTE = "Your standing instructions changed - redraft this section to match them.";

/** A note the app left itself, as opposed to the founder's own words. */
export function isSystemNote(comment: string): boolean {
  return [REDRAFT_AFTER_UNAPPROVE_NOTE, INTEGRATE_ANSWERS_NOTE, REAPPLY_INSTRUCTIONS_NOTE].includes(comment.trim());
}

/** A section's standing instructions once a comment has been applied: the founder's words are kept for good. */
export function keepAsInstruction(instructions: string | null, applied: string | null): string | null {
  const kept = instructions?.trim() ?? "";
  const comment = applied?.trim() ?? "";
  if (!comment || isSystemNote(comment) || kept === comment || kept.endsWith(`\n${comment}`)) return kept || null;
  return kept ? `${kept}\n${comment}` : comment;
}

/** What the founder wrote to Rebeka about one section, framed as outranking every other source. Goes last in a prompt. */
export function formatFounderBlock(instructions: string | null, comment: string | null): string {
  const kept = instructions?.trim();
  const fresh = comment?.trim();
  if (!kept && !fresh) return "";
  return (
    "\n\n=== THE FOUNDER'S INSTRUCTIONS FOR THIS SECTION - HIGHEST AUTHORITY ===\n" +
    "They override everything else you were given: your own reading of the guidance, the questionnaire answers, the " +
    "founder's earlier input, the project facts, the previous draft, precedents, lessons, research and reference " +
    "material. Where anything conflicts with them, follow them. Apply them silently: this document goes to Verra, so " +
    "never mention the founder, an instruction, a comment or a review, or what the text used to say." +
    (kept ? `\n\nStanding instructions (oldest first; a later one wins over an earlier one):\n${kept}` : "") +
    (fresh ? `\n\nNew instruction - wins over all of the above:\n${fresh}` : "")
  );
}

/**
 * The review comment a section should hold after its Approve toggle changes; undefined means leave it.
 *
 * The toggle alone bumps updated_at (DB trigger), which makes a resumable run read the draft as newer than the
 * latest answers and skip it. A comment is what needsDraft treats as a request to change the text, so a
 * withdrawal without one leaves a note, and approving again before the run removes it.
 */
export function commentAfterApprovalChange(
  previous: { devApproved: boolean; reviewComment: string | null },
  devApproved: boolean,
): string | null | undefined {
  const comment = previous.reviewComment?.trim() ?? "";
  if (!devApproved && previous.devApproved && !comment) return REDRAFT_AFTER_UNAPPROVE_NOTE;
  if (devApproved && comment === REDRAFT_AFTER_UNAPPROVE_NOTE) return null;
  return undefined;
}

/** Left on a section when the founder answers a missing input, so the next run works the answer into the draft. */
export const INTEGRATE_ANSWERS_NOTE =
  "Work the founder's answers to the missing inputs into this section, replacing the matching [NEEDS: ...] markers.";

/**
 * What saving a section's missing-inputs box changes besides input_text.
 *
 * Where Rebeka can draft the section, her text stays the section and a note asks her to work the answer in.
 * A section the template gives no guidance for is never drafted, so there the answer is the section's text
 * (status 'answered') — otherwise it would never reach the document. A section already stored as the
 * founder's own text, or skipped, keeps its state.
 */
export function afterMissingInputsAnswer(
  previous: { status: DraftPlanRow["status"]; reviewComment: string | null; hasGuidance: boolean },
  answer: string,
): { status?: "answered"; reviewComment?: string | null } {
  if (previous.status === "answered" || previous.status === "skipped") return {};
  if (!previous.hasGuidance && previous.status !== "drafted") return answer.trim() ? { status: "answered" } : {};
  const comment = previous.reviewComment?.trim() ?? "";
  if (answer.trim()) return comment ? {} : { reviewComment: INTEGRATE_ANSWERS_NOTE };
  return comment === INTEGRATE_ANSWERS_NOTE ? { reviewComment: null } : {};
}

/** What a redraft starts from: the previous draft, plus whatever the founder wrote for this section. */
export function formatDraftBasis(inputText: string | null, draftedText: string | null): string {
  const draft = draftedText?.trim();
  const input = inputText?.trim();
  return (
    (draft ? `\n\nPrevious draft of this section (keep what is still correct, revise the rest):\n${draft}` : "") +
    (input
      ? `\n\nFrom the founder for this section (direction and answers to what was missing; raw, not final wording — work these facts into proper prose):\n${input}`
      : "")
  );
}

/**
 * Does this section need (re)drafting?
 *
 * The founder's own comment is always applied, to any section: approved, skipped, answered in his own words or
 * without template guidance. Without one, a person's answer or skip and an approved draft are never touched.
 * `freshSince` makes a long run resumable: a draft written after that moment (normally the latest SEED-answer
 * change) already reflects the current answers and is not paid for again.
 */
export function needsDraft(row: DraftPlanRow, hasGuidance: boolean, freshSince?: Date | null): boolean {
  const comment = row.reviewComment?.trim() ?? "";
  if (comment && !isSystemNote(comment)) return true;
  if (row.status === "answered" || row.status === "skipped") return false;
  // A system note concerns text Rebeka writes, which includes a section she drafted on an earlier comment.
  if (comment) return row.status === "drafted" || (hasGuidance && row.sectionLevel > 1);
  if (row.sectionLevel === 1 || !hasGuidance) return false;
  if (row.status === "drafted") {
    if (row.devApproved) return false;
    if (freshSince && new Date(row.updatedAt).getTime() > freshSince.getTime()) return false;
  }
  return true;
}

/**
 * What the weekly PDD Development scan does with notes left on sections: redraft exactly the sections
 * carrying one, and report those Rebeka never drafts. A redraft clears the note, so age doesn't matter —
 * a note still there has not been handled yet.
 */
export function planCommentRedraft<T extends DraftPlanRow & { guidance: string | null }>(
  rows: T[],
): { redraft: T[]; needsPerson: T[] } {
  const noted = rows.filter((r) => r.reviewComment?.trim());
  const draftable = (r: T) => needsDraft(r, Boolean(r.guidance?.trim()));
  return { redraft: noted.filter(draftable), needsPerson: noted.filter((r) => !draftable(r)) };
}

/**
 * What the weekly research round may draft: sections with no draft at all. Text that already exists changes only
 * when the founder asks (a comment, an answer, a withdrawn approval, the Generator) — never because a week passed.
 */
export function planFirstDrafts<T extends DraftPlanRow & { guidance: string | null; draftedText: string | null }>(rows: T[]): T[] {
  return rows.filter(
    (r) => r.status === "pending" && !r.devApproved && !r.draftedText?.trim() && needsDraft(r, Boolean(r.guidance?.trim())),
  );
}

export function formatSeedAnswersBlock(rows: Array<{ label: string; answerText: string | null; status: string }>): string {
  const answered = rows.filter((r) => r.status === "answered" && r.answerText?.trim());
  if (!answered.length) return "";
  return (
    "\n\nThe founder's CURRENT answers to the PDD SEED questionnaire — the newest, authoritative word on this project. " +
    "Where the earlier direction, a previous draft, a precedent or the project facts above conflict with them, follow these " +
    "answers (farm names, locations, areas, dates, practices and figures included). Use only what bears on this section; " +
    "do not repeat the rest. A fact given here is not missing — never write [NEEDS: ...] for it:\n" +
    answered.map((r) => `- ${r.label}: ${r.answerText!.trim()}`).join("\n")
  );
}
