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

/**
 * Does this section need (re)drafting?
 *
 * A person's own answer or skip is never touched, and neither is a draft they approved — unless they
 * then left a review comment on it, which is a request to change it. `freshSince` makes a long run
 * resumable: a draft written after that moment (normally the latest SEED-answer change) already
 * reflects the current answers and is not paid for again.
 */
export function needsDraft(row: DraftPlanRow, hasGuidance: boolean, freshSince?: Date | null): boolean {
  if (row.sectionLevel === 1 || !hasGuidance) return false;
  if (row.status === "answered" || row.status === "skipped") return false;
  if (row.reviewComment?.trim()) return true;
  if (row.status === "drafted") {
    if (row.devApproved) return false;
    if (freshSince && new Date(row.updatedAt).getTime() > freshSince.getTime()) return false;
  }
  return true;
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
