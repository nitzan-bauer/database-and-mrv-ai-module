import { test } from "node:test";
import assert from "node:assert/strict";
import { approvalReadiness, hasSectionCard, type ReadinessRow } from "../src/lib/pdd/approvalReadiness.ts";

const row = (sectionIndex: number, over: Partial<ReadinessRow> = {}): ReadinessRow => ({
  sectionIndex,
  sectionTitle: `Section ${sectionIndex}`,
  sectionLevel: 2,
  status: "drafted",
  devApproved: false,
  ...over,
});
const heading = (i: number, over: Partial<ReadinessRow> = {}) => row(i, { sectionLevel: 1, status: "pending", ...over });

test("approving a drafted section moves the clock, and it is no longer counted as awaiting review", () => {
  const before = approvalReadiness([heading(0), row(1), row(2)], {}).overall;
  const after = approvalReadiness([heading(0), row(1, { devApproved: true }), row(2)], {}).overall;
  assert.deepEqual(before, { total: 2, approved: 0, drafted: 2, approvedPct: 0 });
  assert.deepEqual(after, { total: 2, approved: 1, drafted: 1, approvedPct: 50 });
});

test("a chapter heading counts only when it has tables of its own", () => {
  const rows = [heading(0, { status: "answered" }), row(1), heading(2)];
  assert.equal(hasSectionCard(rows[0], { 2: [{}] }), false);
  const { overall, chapters } = approvalReadiness(rows, { 2: [{}] });
  assert.deepEqual([overall.total, overall.approved], [2, 0]);
  assert.deepEqual(chapters.map((c) => [c.chapterTitle, c.total]), [["Section 0", 1], ["Section 2", 1]]);
});

test("text the founder wrote counts once he approves it, and chapters add up to the whole", () => {
  const rows = [heading(0), row(1, { status: "answered" }), heading(2), row(3, { status: "pending", devApproved: true })];
  const { overall, chapters } = approvalReadiness(rows, {});
  assert.equal(overall.approved, 1);
  assert.equal(chapters.reduce((n, c) => n + c.approved, 0), overall.approved);
  assert.equal(chapters.reduce((n, c) => n + c.total, 0), overall.total);
});

test("an empty project reads 0%", () => {
  assert.equal(approvalReadiness([], {}).overall.approvedPct, 0);
});
