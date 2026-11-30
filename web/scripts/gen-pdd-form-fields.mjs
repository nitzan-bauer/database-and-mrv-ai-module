// Regenerates src/lib/pdd/formFields.generated.json from the Verra template, so screens can list the PDD's
// table and checkbox fields without reading the .docx. tests/formXml.test.mts fails when it is out of date.
// Run from web/:  node scripts/gen-pdd-form-fields.mjs
import fs from "node:fs";
import { readZip } from "../src/lib/ingest/zip.ts";
import { deriveFields } from "../src/lib/pdd/formXml.ts";

const template = new URL("../../docs/source/VCS_Project_Description_Template_v5.0A.docx", import.meta.url);
const xml = readZip(fs.readFileSync(template)).find((e) => e.name === "word/document.xml").data.toString("utf8");
const fields = deriveFields(xml);
fs.writeFileSync(new URL("../src/lib/pdd/formFields.generated.json", import.meta.url), `${JSON.stringify(fields, null, 1)}\n`);

const count = (kind) => fields.filter((f) => f.kind === kind).length;
console.log(`${fields.length} fields: ${count("text")} text, ${count("list")} lists, ${count("choice")} checkbox questions`);
