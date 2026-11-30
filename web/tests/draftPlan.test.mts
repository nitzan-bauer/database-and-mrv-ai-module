import { test } from "node:test";
import assert from "node:assert/strict";
import {
  commentAfterApprovalChange,
  formatSeedAnswersBlock,
  needsDraft,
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
