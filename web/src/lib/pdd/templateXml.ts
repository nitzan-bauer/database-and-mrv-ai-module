/**
 * Pure readers and editors of the Verra template's own word/document.xml. No imports, so they are testable
 * against the real template file.
 */

/** Checkbox ids read out of VCS_Project_Description_Template_v5.0A.docx. */
export const TEMPLATE_CHECKBOXES = {
  creditingFiveYears: "-664406677",
  creditingTwentyYears: "2144529196",
  scaleProject: "-1335066188",
  scaleLargeProject: "-67117652",
} as const;

/**
 * The title of a paragraph chunk that starts a section, or null.
 *
 * A heading style alone is not enough: the section list (lib/ingest/docx.ts) skips paragraphs with no text, and
 * this template has an empty Heading3 that only carries a section break. Counting it shifted every later
 * section's text one heading up.
 */
export function sectionHeadingTitle(chunk: string): string | null {
  const style = chunk.match(/<w:pStyle w:val="([^"]+)"\s*\/>/)?.[1] ?? "";
  if (!/^(title|heading\d+)$/i.test(style)) return null;
  // <w:t(?:\s[^>]*)?> needs the boundary after "w:t", or <w:tab/> reads as an unclosed text run.
  const text = [...chunk.matchAll(/<w:t(?:\s[^>]*)?\/>|<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)].map((m) => m[1] ?? "").join("");
  return text.trim() || null;
}

/**
 * Sets one checkbox content control, targeted by its own `<w:id>`: both the visible glyph (☐/☒) and the
 * `w14:checked` state Word itself reads. An unknown id leaves the document unchanged.
 */
export function setCheckboxById(xml: string, checkboxId: string, checked: boolean): string {
  const idIdx = xml.indexOf(`<w:id w:val="${checkboxId}"`);
  if (idIdx === -1) return xml;
  const sdtStart = xml.lastIndexOf("<w:sdt>", idIdx);
  const sdtEndTag = xml.indexOf("</w:sdt>", idIdx);
  if (sdtStart === -1 || sdtEndTag === -1) return xml;
  const sdtEnd = sdtEndTag + "</w:sdt>".length;
  let block = xml.slice(sdtStart, sdtEnd);
  block = block.replace(/<w:t>[☐☒]<\/w:t>/, `<w:t>${checked ? "☒" : "☐"}</w:t>`);
  block = block.replace(/<w14:checked w14:val="[01]" \/>/, `<w14:checked w14:val="${checked ? "1" : "0"}" />`);
  return xml.slice(0, sdtStart) + block + xml.slice(sdtEnd);
}
