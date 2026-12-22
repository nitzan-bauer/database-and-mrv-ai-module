import { test } from "node:test";
import assert from "node:assert/strict";
import { approvalComment, parseProposals } from "../src/lib/pdd/proposals.ts";

const offered = new Set([3, 7]);

test("proposals are read only for offered sections, once each, up to the cap", () => {
  const answer = 'Here: [{"id":3,"change":"add\\nthe rule","evidence":"VM0042"},{"id":3,"change":"again"},{"id":99,"change":"x"},{"id":"7","change":"update"}]';
  assert.deepEqual(parseProposals(answer, offered, 5), [
    { sectionIndex: 3, change: "add the rule", evidence: "VM0042" },
    { sectionIndex: 7, change: "update", evidence: null },
  ]);
  assert.equal(parseProposals(answer, offered, 1).length, 1);
});

test("an unreadable answer or an empty change proposes nothing", () => {
  for (const answer of ["", "no changes needed", "[{broken", '{"id":3}', '[{"id":3,"change":" "}]', "[null]"]) {
    assert.deepEqual(parseProposals(answer, offered, 5), []);
  }
});

test("an approved proposal becomes one line of instruction, after whatever was already waiting", () => {
  assert.equal(approvalComment("Add\na farm", "CarboNature", null), "Approved update: Add a farm (source: CarboNature)");
  assert.equal(approvalComment("Add a farm", null, "shorter"), "shorter\nApproved update: Add a farm");
});
