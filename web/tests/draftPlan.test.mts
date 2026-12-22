import { test } from "node:test";
import assert from "node:assert/strict";
import {
  afterMissingInputsAnswer,
  commentAfterApprovalChange,
  formatDraftBasis,
  formatFounderBlock,
  keepAsInstruction,
  REAPPLY_INSTRUCTIONS_NOTE,
  formatSeedAnswersBlock,
  INTEGRATE_ANSWERS_NOTE,
  needsDraft,
  planCommentRedraft,
  planFirstDrafts,
  REDRAFT_AFTER_UNAPPROVE_NOTE,
  type DraftPlanRow,
} from "../src/lib/pdd/draftPlan.ts";

const row = (over: Partial<DraftPlanRow> = {}): DraftPlanRow => ({
  sectionLevel: 2,
  status: "drafted",
  updatedAt: "2026-11-30T07:00:00Z",
  reviewComment: null,
  devApproved: false,
  ...over,
});
const answersChanged = new Date("2026-11-30T06:00:00Z");

test("a person's answer, skip, chapter header or section without guidance is never drafted", () => {
  assert.equal(needsDraft(row({ status: "answered" }), true), false);
  assert.equal(needsDraft(row({ status: "skipped" }), true), false);
  assert.equal(needsDraft(row({ sectionLevel: 1, status: "pending" }), true), false);
  assert.equal(needsDraft(row({ status: "pending" }), false), false);
});

test("a draft older than the latest answers is redrafted; a newer one is left, so a run resumes", () => {
  assert.equal(needsDraft(row({ updatedAt: "2026-11-30T05:00:00Z" }), true, answersChanged), true);
  assert.equal(needsDraft(row(), true, answersChanged), false);
  assert.equal(needsDraft(row({ status: "pending" }), true, answersChanged), true);
});

test("an approved draft is kept unless the founder left a comment on it", () => {
  assert.equal(needsDraft(row({ devApproved: true }), true), false);
  assert.equal(needsDraft(row({ devApproved: true, reviewComment: "change the table" }), true, answersChanged), true);
});

test("the answers block carries answered questions only", () => {
  const block = formatSeedAnswersBlock([
    { label: "Baseline scenario", answerText: "rainfed grains", status: "answered" },
    { label: "Known risks", answerText: "", status: "pending" },
  ]);
  assert.match(block, /Baseline scenario: rainfed grains/);
  assert.doesNotMatch(block, /Known risks/);
  assert.equal(formatSeedAnswersBlock([]), "");
});

test("withdrawing an approval without a comment leaves a note, so the next run redrafts the section", () => {
  const note = commentAfterApprovalChange({ devApproved: true, reviewComment: null }, false);
  assert.equal(note, REDRAFT_AFTER_UNAPPROVE_NOTE);
  // The toggle itself bumps updated_at past the latest answers; the note must still get it redrafted.
  assert.equal(needsDraft(row({ devApproved: false, reviewComment: note! }), true, answersChanged), true);
});

test("a founder's own comment is never replaced, and only a real withdrawal leaves a note", () => {
  assert.equal(commentAfterApprovalChange({ devApproved: true, reviewComment: "fix the table" }, false), undefined);
  assert.equal(commentAfterApprovalChange({ devApproved: false, reviewComment: null }, false), undefined);
  assert.equal(commentAfterApprovalChange({ devApproved: false, reviewComment: "fix the table" }, true), undefined);
});

test("approving again before a run removes the note, so the approved text is kept", () => {
  assert.equal(commentAfterApprovalChange({ devApproved: false, reviewComment: REDRAFT_AFTER_UNAPPROVE_NOTE }, true), null);
});

test("an answer to a missing input asks for a redraft, even of a section already newer than the questionnaire", () => {
  const change = afterMissingInputsAnswer({ status: "drafted", reviewComment: null, hasGuidance: true }, "120 ha.");
  assert.deepEqual(change, { reviewComment: INTEGRATE_ANSWERS_NOTE });
  assert.equal(needsDraft(row({ devApproved: true, reviewComment: change.reviewComment! }), true, answersChanged), true);
});

test("the founder's own comment survives, and clearing the answer takes the note back", () => {
  const prev = { status: "drafted" as const, hasGuidance: true };
  assert.deepEqual(afterMissingInputsAnswer({ ...prev, reviewComment: "expand" }, "120 ha"), {});
  assert.deepEqual(afterMissingInputsAnswer({ ...prev, reviewComment: INTEGRATE_ANSWERS_NOTE }, "  "), { reviewComment: null });
  assert.deepEqual(afterMissingInputsAnswer({ ...prev, reviewComment: "expand" }, ""), {});
});

test("where Rebeka never drafts, the answer is the section's text so it still reaches the document", () => {
  assert.deepEqual(afterMissingInputsAnswer({ status: "pending", reviewComment: null, hasGuidance: false }, "x"), { status: "answered" });
  assert.deepEqual(afterMissingInputsAnswer({ status: "answered", reviewComment: null, hasGuidance: true }, "x"), {});
  assert.deepEqual(afterMissingInputsAnswer({ status: "skipped", reviewComment: null, hasGuidance: true }, "x"), {});
});

test("a redraft works from both the previous draft and what the founder added", () => {
  const basis = formatDraftBasis("120 ha", "The farm covers [NEEDS: area].");
  assert.match(basis, /Previous draft[\s\S]*NEEDS: area/);
  assert.match(basis, /From the founder[\s\S]*120 ha/);
  assert.doesNotMatch(formatDraftBasis(null, "text"), /From the founder/);
  assert.doesNotMatch(formatDraftBasis("120 ha", null), /Previous draft/);
  assert.equal(formatDraftBasis(" ", null), "");
});

test("the weekly scan redrafts exactly the sections with a waiting note, however old the note is", () => {
  const rows = [
    { ...row({ devApproved: false }), sectionIndex: 1, guidance: "g" },
    { ...row({ reviewComment: "expand", updatedAt: "2026-01-01T00:00:00Z" }), sectionIndex: 2, guidance: "g" },
    { ...row({ reviewComment: "add figures", devApproved: true }), sectionIndex: 3, guidance: "g" },
    { ...row({ reviewComment: "shorter", status: "answered" }), sectionIndex: 4, guidance: "g" },
    { ...row({ reviewComment: "what is this", status: "pending" }), sectionIndex: 5, guidance: null },
    { ...row({ reviewComment: "  " }), sectionIndex: 6, guidance: "g" },
  ];
  const plan = planCommentRedraft(rows);
  assert.deepEqual(plan.redraft.map((r) => r.sectionIndex), [2, 3, 4, 5]);
  assert.deepEqual(plan.needsPerson.map((r) => r.sectionIndex), []);
});

test("the weekly research round drafts only sections that were never drafted", () => {
  const base = { guidance: "g", draftedText: null as string | null };
  const rows = [
    { ...base, ...row({ status: "pending" }), sectionIndex: 1 },
    { ...base, ...row({ status: "drafted" }), sectionIndex: 2, draftedText: "text" },
    { ...base, ...row({ status: "pending" }), sectionIndex: 3, draftedText: "reset, but has a draft" },
    { ...base, ...row({ status: "pending", sectionLevel: 1 }), sectionIndex: 4 },
    { ...base, ...row({ status: "pending" }), sectionIndex: 5, guidance: null },
    { ...base, ...row({ status: "answered" }), sectionIndex: 6 },
    { ...base, ...row({ status: "pending", devApproved: true }), sectionIndex: 7 },
  ];
  assert.deepEqual(planFirstDrafts(rows).map((r) => r.sectionIndex), [1]);
});

test("the founder's comment is applied to any section, a note the app left only where Rebeka writes", () => {
  for (const over of [{ status: "answered" as const }, { status: "skipped" as const }, { devApproved: true }, { sectionLevel: 1 }]) {
    assert.equal(needsDraft(row({ ...over, reviewComment: "correct the county" }), false), true);
  }
  assert.equal(needsDraft(row({ status: "answered", reviewComment: REDRAFT_AFTER_UNAPPROVE_NOTE }), true), false);
  assert.equal(needsDraft(row({ reviewComment: REAPPLY_INSTRUCTIONS_NOTE }), false), true);
  assert.equal(needsDraft(row(), false), false);
});

test("an applied comment is kept as a standing instruction, the app's own notes are not", () => {
  assert.equal(keepAsInstruction(null, "five farms"), "five farms");
  assert.equal(keepAsInstruction("five farms", "Timau, not Nairobi"), "five farms\nTimau, not Nairobi");
  assert.equal(keepAsInstruction("five farms\nTimau", "Timau"), "five farms\nTimau");
  assert.equal(keepAsInstruction("five farms", INTEGRATE_ANSWERS_NOTE), "five farms");
  assert.equal(keepAsInstruction(null, "  "), null);
});

test("the founder's block carries both, with the new instruction winning, and is empty without them", () => {
  const block = formatFounderBlock("five farms", "use hectares");
  assert.match(block, /HIGHEST AUTHORITY[\s\S]*five farms[\s\S]*wins over all of the above:\nuse hectares/);
  assert.equal(formatFounderBlock(null, " "), "");
});

test("an answer on a section she drafted on a comment asks for a redraft rather than replacing the text", () => {
  assert.deepEqual(afterMissingInputsAnswer({ status: "drafted", reviewComment: null, hasGuidance: false }, "x"), {
    reviewComment: INTEGRATE_ANSWERS_NOTE,
  });
});
