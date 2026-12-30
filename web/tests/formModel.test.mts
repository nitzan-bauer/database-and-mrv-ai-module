import { test } from "node:test";
import assert from "node:assert/strict";
import {
  autoFormValues,
  effectiveValues,
  fieldsNeedingFill,
  ghgTableNote,
  parseFormAnswer,
  stripLinesCoveredByTables,
  type SavedValue,
  isUnderDevelopmentRequest,
  UNDER_VALIDATION_FIELD_ID,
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

test("a newer answer reopens only the cells she left empty", () => {
  const answer = new Date("2026-11-30T09:30:00Z");
  const at = "2026-11-30T09:00:00Z";
  const saved = new Map([
    [date.id, rebeka("01-Jan-2027", at)],
    [gate.id, rebeka(null, at)],
  ]);
  assert.deepEqual(fieldsNeedingFill([date, gate], saved, {}, open, answer), [gate]);
});

test("a note makes her fill again; approval stops her", () => {
  const saved = new Map([[date.id, rebeka("01-Jan-2027", "2026-11-30T09:00:00Z")]]);
  assert.deepEqual(fieldsNeedingFill([date], saved, {}, open, null), []);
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

const noFacts = { methodology: null, projectStartDisplay: null, creditingStartDisplay: null, creditingEndDisplay: null, org: null };
const later = "Reported at verification";

test("the first 4.5.2 table restates the second one with the buffer added back", () => {
  const afterBuffer = JSON.stringify([
    ["11-Nov-2026", "31-Dec-2026", later, later, "0", "0", later, later, "0"],
    ["01-Jan-2027", "31-Dec-2027", later, later, "0", "5,098", later, later, "19,180"],
    ["01-Jan-2028", "31-Dec-2028", "", "", "", "", "", "", "n/a"],
    ["Total", "", "", "", "0", "5,098", "", "", "19,180"],
  ]);
  const ghg = [{ startDisplay: "01-Jan-2027", endDisplay: "31-Dec-2027", totalTco2e: 1, bufferTco2e: 1 }];
  assert.deepEqual(JSON.parse(autoFormValues({ ...noFacts, ghg, afterBuffer }).t74), [
    ["11-Nov-2026", "31-Dec-2026", later, later, "0", later, later, "0"],
    ["01-Jan-2027", "31-Dec-2027", later, later, "0", later, later, "24,278"],
    ["01-Jan-2028", "31-Dec-2028", later, later, later, later, later, later],
    ["Total", "", "", "", "0", "", "", "24,278"],
  ]);
});

test("without a saved second table the first one comes from the stored estimates", () => {
  const ghg = [
    { startDisplay: "01-Jan-2027", endDisplay: "31-Dec-2027", totalTco2e: 5298, bufferTco2e: 1408 },
    { startDisplay: "01-Jan-2028", endDisplay: "31-Dec-2028", totalTco2e: 5298, bufferTco2e: 1408 },
  ];
  const rows = JSON.parse(autoFormValues({ ...noFacts, ghg }).t74);
  assert.deepEqual(rows[0], ["01-Jan-2027", "31-Dec-2027", later, later, later, later, later, "6,706"]);
  assert.deepEqual(rows[2], ["Total", "", "", "", "", "", "", "13,412"]);
  const unknown = JSON.parse(autoFormValues({ ...noFacts, ghg: [{ ...ghg[0], bufferTco2e: null }] }).t74);
  assert.equal(unknown[0][7], "[NEEDS: value]");
  assert.equal(autoFormValues({ ...noFacts, ghg: [] }).t74, undefined);
});

test("the note names the basis of the stored estimates only when the table is built from them", () => {
  const estimate = { startDisplay: "01-Jan-2028", extrapolated: true, basis: "1,823 ha" };
  assert.match(ghgTableNote([estimate]), /for 1,823 ha\. .*From 01-Jan-2028 the last given annual figure is continued/);
  assert.doesNotMatch(ghgTableNote(null), /ha|continued/);
});

test("a table row in the text is never taken for a repeated label line", () => {
  const text = "| Audit type: | x |\n| --- | --- |";
  assert.equal(stripLinesCoveredByTables(text, [audits], { t1: '[["Validation","VCS"]]' }), text);
});

test("a Verra project ID alone leaves the cover's request at pipeline listing (under development)", () => {
  assert.equal(isUnderDevelopmentRequest(null, {}), true);
  assert.equal(isUnderDevelopmentRequest("6493", {}), true);
  assert.equal(isUnderDevelopmentRequest("6493", { [UNDER_VALIDATION_FIELD_ID]: "01-Mar-2027" }), false);
});
