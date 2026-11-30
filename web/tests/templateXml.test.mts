import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { readZip } from "../src/lib/ingest/zip.ts";
import { sectionHeadingTitle, setCheckboxById, TEMPLATE_CHECKBOXES } from "../src/lib/pdd/templateXml.ts";

const template = new URL("../../docs/source/VCS_Project_Description_Template_v5.0A.docx", import.meta.url);
const xml = readZip(fs.readFileSync(template)).find((e) => e.name === "word/document.xml")!.data.toString("utf8");
const titles = xml
  .split(/(?=<w:p[ >])/)
  .map(sectionHeadingTitle)
  .filter((t): t is string => t !== null);

// The questionnaire's section list drops paragraphs with no text, so the document builder has to as well:
// one empty Heading3 in this template shifted every section from 4.4.3 onward by one heading.
test("an empty heading paragraph is not a section", () => {
  assert.equal(titles.length, 96);
  assert.equal(titles[78], "Long-Term Average");
  assert.equal(titles[82], "Monitoring");
});

test("the crediting period and project scale boxes are ticked by their own ids", () => {
  const state = (doc: string, id: string) => {
    const at = doc.indexOf(`<w:id w:val="${id}"`);
    const block = doc.slice(doc.lastIndexOf("<w:sdt>", at), doc.indexOf("</w:sdt>", at));
    return block.match(/<w:t>([☐☒])<\/w:t>/)?.[1];
  };
  for (const id of [TEMPLATE_CHECKBOXES.creditingTwentyYears, TEMPLATE_CHECKBOXES.scaleProject]) {
    assert.equal(state(xml, id), "☐");
    assert.equal(state(setCheckboxById(xml, id, true), id), "☒");
  }
});
