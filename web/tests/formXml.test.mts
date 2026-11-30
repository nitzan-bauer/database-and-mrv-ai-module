import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { readZip } from "../src/lib/ingest/zip.ts";
import { CHOICE_SPECS, IGNORED_CHECKBOX_IDS, TABLE_SPECS, TEMPLATE_TABLE_COUNT } from "../src/lib/pdd/formSpec.ts";
import { applyForm, deriveFields, templateTables, type FormField } from "../src/lib/pdd/formXml.ts";
import { sectionHeadingTitle } from "../src/lib/pdd/templateXml.ts";

const template = new URL("../../docs/source/VCS_Project_Description_Template_v5.0A.docx", import.meta.url);
const xml = readZip(fs.readFileSync(template)).find((e) => e.name === "word/document.xml")!.data.toString("utf8");
const fields = deriveFields(xml);
const generated = JSON.parse(
  fs.readFileSync(new URL("../src/lib/pdd/formFields.generated.json", import.meta.url), "utf8"),
) as FormField[];

const textOf = (x: string) => [...x.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)].map((m) => m[1]).join("");
/** Everything from the first section on — the front matter is dropped from the document. */
const body = (x: string) => x.slice(x.search(/<w:pStyle w:val="(Title|Heading\d)"\s*\/>/));
const tables = (x: string) => templateTables(x).map(([a, b]) => x.slice(a, b));

test("the field list the screens read is the template's own", () => {
  assert.deepEqual(generated, JSON.parse(JSON.stringify(fields)));
});

test("every table has a spec, and every checkbox belongs to a question", () => {
  assert.equal(templateTables(xml).length, TEMPLATE_TABLE_COUNT);
  assert.deepEqual(
    TABLE_SPECS.map((s) => s.n),
    Array.from({ length: TEMPLATE_TABLE_COUNT }, (_, i) => i + 1),
  );
  const inTemplate = [...body(xml).matchAll(/<w:sdt>(?:(?!<\/w:sdt>)[\s\S])*?<w14:checkbox>/g)].map(
    (m) => m[0].match(/<w:id w:val="(-?\d+)"/)![1],
  );
  const specified = CHOICE_SPECS.flatMap((c) => c.ids).filter((id) => id !== "plain");
  assert.deepEqual([...specified, ...IGNORED_CHECKBOX_IDS].sort(), inTemplate.sort());
  assert.equal(new Set(fields.map((f) => f.id)).size, fields.length);
  assert.ok(fields.every((f) => f.sectionIndex >= 0 && f.label.trim()));
});

test("with no values, guidance tables are gone and no instruction is left in a fill cell", () => {
  const out = applyForm(xml, {});
  assert.equal(templateTables(out).length, TEMPLATE_TABLE_COUNT - TABLE_SPECS.filter((s) => s.kind === "guidance").length);
  const all = tables(out)
    .filter((t) => !t.includes("Estimated baseline emissions")) // the GHG table is filled by its own step
    .map(textOf)
    .join("\n");
  for (const placeholder of ["DD-MMM-YYYY", "Choose an item", "State the", "Describe the", "Guidance on", "Add rows as needed"]) {
    assert.ok(!all.includes(placeholder), `"${placeholder}" is still in a table`);
  }
  assert.ok(!body(out).includes("<w:t>☒</w:t>"), "nothing is ticked without a value");
  // The section list — and with it where every text lands — is unchanged.
  const headings = (x: string) => x.split(/(?=<w:p[ >])/).map(sectionHeadingTitle).filter(Boolean);
  assert.deepEqual(headings(out), headings(xml));
});

test("every field's value reaches the document", () => {
  const values: Record<string, string> = {};
  fields.forEach((f, i) => {
    if (f.kind === "text") values[f.id] = `ZZ${i}ZZ`;
    else if (f.kind === "list") values[f.id] = JSON.stringify([f.columns.map((_, c) => `ZZ${i}_${c}ZZ`), [`ZZ${i}_second_rowZZ`]]);
    else values[f.id] = f.options[0];
  });
  const out = applyForm(xml, values);
  const written = textOf(out);
  for (const [i, f] of fields.entries()) {
    if (f.kind === "text") assert.ok(written.includes(`ZZ${i}ZZ`), `${f.id} ${f.label}`);
    if (f.kind === "list") {
      assert.ok(written.includes(`ZZ${i}_0ZZ`), f.id);
      assert.ok(written.includes(`ZZ${i}_${f.columns.length - 1}ZZ`), f.id);
      assert.ok(written.includes(`ZZ${i}_second_rowZZ`), f.id);
    }
  }
  const ticked = (body(out).match(/<w:t>☒<\/w:t>/g) ?? []).length;
  assert.equal(ticked, CHOICE_SPECS.length);
});
