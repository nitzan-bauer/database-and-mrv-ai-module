import { test } from "node:test";
import assert from "node:assert/strict";
import {
  autoFormValues,
  effectiveValues,
  fieldsNeedingFill,
  parseFormAnswer,
  stripLinesCoveredByTables,
  type SavedValue,
} from "../src/lib/pdd/formModel.ts";
import type { FormField } from "../src/lib/pdd/formXml.ts";

const base = { sectionIndex: 1, fill: "ai" as const };
const date: FormField = { ...base, id: "t3.r1c1", kind: "text", label: "Pipeline listing request date" };
const audits: FormField = { ...base, id: "t1", kind: "list", label: "Audits", columns: [{ label: "Audit type" }, { label: "Program" }] };
const gate: FormField = { ...base, id: "cb1", kind: "choice", label: "Registered before?", options: ["Yes", "No"] };
const sanctions: FormField = { ...gate, id: "cb2", fill: "person" };
const fields = [date, audits, gate, sanctions];

const open = { status: "drafted", devApproved: false, reviewComment: null, updatedAt: "2026-11-30T10:00:00Z" };
const rebeka = (value: string | null, at = "2026-11-30T11:00:00Z"): SavedValue => ({ value, by: "rebeka", at });

test("Rebeka fills what is hers, unknown to the system and not yet attempted", () => {
  assert.deepEqual(fieldsNeedingFill(fields, new Map(), {}, open, null), [date, audits, gate]);
  assert.deepEqual(fieldsNeedingFill(fields, new Map(), { [date.id]: "07-Jul-2026" }, open, null), [audits, gate]);
  const saved = new Map([
    [date.id, rebeka(null)],
    [audits.id, { value: "[]", by: "nitzan@example.com", at: "2026-11-01T00:00:00Z" }],
  ]);
  assert.deepEqual(fieldsNeedingFill(fields, saved, {}, open, null), [gate]);
});

test("a newer answer or note makes her fill again; approval stops her", () => {
  const saved = new Map([[date.id, rebeka("01-Jan-2027", "2026-11-30T09:00:00Z")]]);
  assert.deepEqual(fieldsNeedingFill([date], saved, {}, open, null), []);
  assert.deepEqual(fieldsNeedingFill([date], saved, {}, open, new Date("2026-11-30T09:30:00Z")), [date]);
  assert.deepEqual(fieldsNeedingFill([date], saved, {}, { ...open, reviewComment: "fix the date" }, null), [date]);
  assert.deepEqual(fieldsNeedingFill([date], new Map(), {}, { ...open, devApproved: true }, null), []);
});

test("a person's value wins, including a deliberate blank; Rebeka's blank keeps the system's value", () => {
  const auto = { [date.id]: "07-Jul-2026" };
  assert.equal(effectiveValues([date], new Map(), auto)[date.id], "07-Jul-2026");
  assert.equal(effectiveValues([date], new Map([[date.id, rebeka(null)]]), auto)[date.id], "07-Jul-2026");
  const person = new Map([[date.id, { value: null, by: "nitzan@example.com", at: new Date() }]]);
  assert.equal(effectiveValues([date], person, auto)[date.id], undefined);
});

test("her answer is read field by field, and anything unusable counts as missing", () => {
  const text = 'Here:\n```json\n{"t3.r1c1":"[NEEDS: date]","t1":[["Validation","VCS","extra"],["",""]],"cb1":"no"}\n```';
  assert.deepEqual(parseFormAnswer(text, [date, audits, gate]), [
    { id: date.id, value: null },
    { id: audits.id, value: JSON.stringify([["Validation", "VCS"]]) },
    { id: gate.id, value: "No" },
  ]);
  assert.throws(() => parseFormAnswer("I cannot", [date]));
});

test("a draft's line that repeats a filled table is left out, others stay", () => {
  const draft = "Audit type: Validation\n- **Pipeline listing request date**: TBD\nThe project is new.\nNote: keep me";
  const kept = stripLinesCoveredByTables(draft, [date, audits], { t1: JSON.stringify([["Validation", "VCS"]]) });
  assert.equal(kept, "- **Pipeline listing request date**: TBD\nThe project is new.\nNote: keep me");
});

test("a line that says something is missing stays, even beside a filled table", () => {
  const draft = "Audit type: [NEEDS: audit type]";
  assert.equal(stripLinesCoveredByTables(draft, [audits], { t1: JSON.stringify([["Validation", "VCS"]]) }), draft);
});

test("system data fills dates, the proponent, the VM0042 constants and the project scale", () => {
  const auto = autoFormValues({
    methodology: "VM0042 v2.2",
    projectStartDisplay: "07-Jul-2026",
    creditingStartDisplay: "07-Jul-2026",
    creditingEndDisplay: "06-Jul-2046",
    org: { legalName: "A Ltd", address: "x", contactName: "n", contactTitle: "t", contactEmail: "e", contactPhone: "p" },
    ghg: [{ startDisplay: "07-Jul-2026", endDisplay: "31-Dec-2026", totalTco2e: 1000 }],
  });
  assert.equal(auto["t11.r0c1"], "A Ltd");
  assert.equal(auto["t15.r2c1"], "06-Jul-2046");
  assert.equal(auto["cb1681456924"], "No");
  assert.equal(auto["cb-1335066188"], "≤300 000 tCO2e/year (project)");
  assert.equal(auto["t16.r5c1"], "1,000");
  // The period's own length, not the number of vintage rows.
  assert.equal(auto["t16.r6c1"], "20");
  assert.equal(auto["t16.r7c1"], "50");
});

test("punctuation left behind by a removed note is not a value", () => {
  const field = { id: "a", sectionIndex: 1, label: "Outcome", fill: "ai", kind: "text" } as const;
  assert.equal(parseFormAnswer('{"a": "[NEEDS: the outcome]."}', [field])[0].value, null);
  assert.equal(parseFormAnswer('{"a": "A register is planned. [NEEDS: date]."}', [field])[0].value, "A register is planned.");
  const saved = new Map([["a", { value: ".", by: "rebeka", at: "2026-11-30" }]]);
  assert.deepEqual(effectiveValues([field], saved, {}), {});
});
