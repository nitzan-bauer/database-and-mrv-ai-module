import "server-only";
import { readZip } from "../ingest/zip";
import { createZip } from "../kml/zipWriter";
import { sectionHeadingTitle } from "./templateXml";
import { applyForm } from "./formXml";
import { REFERENCES_FIELD_ID, stripLinesCoveredByTables } from "./formModel";
import { hasSectionCard } from "./approvalReadiness";
import { tableRows, textBlocks } from "./textBlocks";
import type { PddSectionStatusRow } from "./sectionStatus";
import { FIELDS_BY_SECTION } from "./formData";
import { imageExtent, inDocumentOrder, insertAfterHeading, placeImages, type PlacedImage } from "./imageXml";

/**
 * Fill in the REAL Verra template file — not a document rebuilt from
 * its extracted outline. generatePddDraft/buildPddDocx's approach threw
 * away everything registerPddTemplate's own extraction never captured:
 * the cover page, Verra's real logo images, headers/footers, fonts,
 * every style. What a person got back read as "some document with the
 * right section titles", not "Verra's template, filled in" — and
 * "built on Verra's template" was stated as a hard requirement, not a
 * preference.
 *
 * So this edits the template's own word/document.xml directly: every
 * other part of the zip (word/media/*, headers, footers, styles,
 * theme, fonts) is carried through completely unchanged, byte for
 * byte. A section's own instructional *paragraphs* (no table) are
 * dropped and replaced with the real fill — but every real Verra
 * <w:tbl> now always stays, whole, whether or not the section has an
 * answer yet (confirmed live: dropping tables broke page layout and
 * made whole sections look corrupted — "the template must stay
 * identical to the original" is a hard requirement, not a preference).
 * Every table cell and checkbox is then filled from the project's form
 * values (formXml.ts), so the answers sit where a real issued PDD has
 * them; a cell without a value is left empty.
 *
 * Paragraphs do not nest in a docx body (confirmed the same way
 * docx.ts's reader relies on it), so splitting document.xml on `<w:p`
 * boundaries safely isolates one paragraph's raw XML per chunk — the
 * same technique lib/ingest/docx.ts's readParagraphs already uses for
 * reading; this is its write-side counterpart.
 *
 * Front matter (everything before "1 Project Details") is Verra's own
 * blank-template instructions — "Instructions for completing this
 * template", file-naming rules, and the like — meant to be deleted, not
 * submitted. Confirmed against a real, issued PDD (screenshot supplied
 * directly, not guessed): every real filing replaces that front matter
 * with its own title page — a "PROJECT DESCRIPTION: <name>" title, the
 * preparer's logo, and a metadata table (project name/ID, crediting
 * period, document date/version, request type). This does the same for
 * CarboNature, reusing Verra's own logo paragraph and TemplateTitle
 * style rather than inventing new visual design.
 */

interface SectionFill {
  /** null = leave as [NEEDS NARRATIVE]; a string = the real, human-confirmed answered text. */
  inputText: string | null;
  /** Set only when status='drafted' — Rebeka's own text, not yet reviewed by a person. */
  draftedText?: string | null;
  /** Approved text is locked: nothing is taken out of it. */
  approved?: boolean;
}

export interface CoverPageFacts {
  projectName: string;
  /** Verra's own registry id, or an honest placeholder — never fabricated. */
  projectIdDisplay: string;
  /**
   * When project activities actually began (e.g. the earliest farmer
   * kick-off meeting) — a real, distinct fact from the crediting period
   * start, which is a Verra-defined date that can land later. Falls back
   * to creditingStartDisplay only when the real activity start isn't
   * known yet, so the cover page never shows a blank.
   */
  projectStartDisplay: string;
  creditingStartDisplay: string;
  creditingEndDisplay: string;
  documentCompletionDateDisplay: string;
  documentVersion: string;
  /** Index into REQUEST_TYPES, or null when the status doesn't map cleanly and a person must confirm. */
  requestTypeChecked: number | null;
  /** CarboNature's own logo, PNG bytes — embedded fresh into the docx. */
  logoPngBuffer: Buffer;
}

/** Verified verbatim against a real issued VM0042 PDD's cover page — not invented wording. */
export const REQUEST_TYPES = [
  "Pipeline listing (under development)",
  "Pipeline listing (under validation)",
  "Registration",
  "Crediting period renewal",
  "Verification approval with revised project description for a project description deviation, including methodology change",
  "Verification approval with revised project description for baseline reassessment",
  "Requantification with revised project description for methodology change",
];

function headingLevel(styleId: string | null): number | null {
  if (!styleId) return null;
  if (/^title$/i.test(styleId)) return 1;
  const m = styleId.match(/^Heading(\d+)$/i);
  return m ? Number(m[1]) : null;
}

function escapeXml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * generatePddDraft's content is Markdown-lite (**bold**, whole-line
 * _italic_ for guidance/disclaimer lines) — the same convention
 * buildPddDocx.ts parses for the from-scratch document. Left unparsed,
 * the asterisks and underscores sit in the Doc as literal characters,
 * which is exactly the "doesn't read as a real document" problem the
 * template switch was meant to fix. Splits one line into runs so **bold**
 * spans become real <w:b/> runs instead of literal asterisks.
 */
function runsForLine(line: string, forceItalic: boolean): string {
  const wholeLineItalic = /^_(.*)_$/.test(line) ? line.slice(1, -1) : null;
  const body = wholeLineItalic ?? line;
  const italic = forceItalic || wholeLineItalic !== null;

  const tokens: { text: string; bold: boolean }[] = [];
  const boldRe = /\*\*(.+?)\*\*/g;
  let lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = boldRe.exec(body))) {
    if (m.index > lastIndex) tokens.push({ text: body.slice(lastIndex, m.index), bold: false });
    tokens.push({ text: m[1], bold: true });
    lastIndex = boldRe.lastIndex;
  }
  if (lastIndex < body.length) tokens.push({ text: body.slice(lastIndex), bold: false });
  if (!tokens.length) tokens.push({ text: body, bold: false });

  const runsXml = tokens
    // A gap marker is its own highlighted run, so it cannot be mistaken for the document's wording.
    .flatMap((t) => t.text.split(/(\[NEEDS:[^\]]*\]?)/).map((text) => ({ text, bold: t.bold, gap: text.startsWith("[NEEDS:") })))
    .filter((t) => t.text)
    .map((t) => {
      const rPrParts = [t.bold ? "<w:b/>" : "", italic ? "<w:i/>" : "", t.gap ? '<w:highlight w:val="yellow"/>' : ""].filter(Boolean);
      const rPr = rPrParts.length ? `<w:rPr>${rPrParts.join("")}</w:rPr>` : "";
      return `<w:r>${rPr}<w:t xml:space="preserve">${escapeXml(t.text)}</w:t></w:r>`;
    })
    .join("");
  return `<w:p>${runsXml}</w:p>`;
}

// The template's portrait text area, in twentieths of a point.
const TEXT_WIDTH_DXA = 9360;

/** A markdown table as a Word table in the template's own table style; the first row is its header. */
function markdownTableXml(rows: string[][]): string {
  // Columns share the width by how much text they hold, within limits so none collapses.
  const weights = rows[0].map((_, c) => Math.sqrt(Math.min(200, Math.max(9, ...rows.map((r) => r[c].length)))));
  const sum = weights.reduce((a, b) => a + b, 0);
  const widths = weights.map((w) => Math.floor((TEXT_WIDTH_DXA * w) / sum));
  const cell = (text: string, c: number, header: boolean) => {
    const pPr = `<w:pPr><w:pStyle w:val="${header ? "TableHeader0" : "TableText"}" /></w:pPr>`;
    const paragraphs = text.split(/<br\s*\/?>/i).map((line) => runsForLine(header ? `**${line.replace(/\*\*/g, "").trim()}**` : line.trim(), false).replace("<w:p>", () => `<w:p>${pPr}`));
    return `<w:tc><w:tcPr><w:tcW w:w="${widths[c]}" w:type="dxa" /></w:tcPr>${paragraphs.join("")}</w:tc>`;
  };
  const row = (cells: string[], r: number) =>
    `<w:tr><w:trPr>${r === 0 ? '<w:cnfStyle w:val="100000000000" />' : ""}<w:cantSplit />${r === 0 ? "<w:tblHeader />" : ""}</w:trPr>` +
    `${cells.map((text, c) => cell(text, c, r === 0)).join("")}</w:tr>`;
  return (
    `<w:tbl><w:tblPr><w:tblStyle w:val="GridTable5Dark-Accent2" /><w:tblW w:w="${TEXT_WIDTH_DXA}" w:type="dxa" />` +
    `<w:tblLayout w:type="fixed" /><w:tblLook w:val="0620" /></w:tblPr>` +
    `<w:tblGrid>${widths.map((w) => `<w:gridCol w:w="${w}" />`).join("")}</w:tblGrid>${rows.map(row).join("")}</w:tbl>` +
    TABLE_SPACER
  );
}

/** Word joins two tables with nothing between them into one. */
const TABLE_SPACER = "<w:p />";

/** One block of a section's text (see textBlocks) as document XML. */
function blockXml(block: string): string {
  const rows = tableRows(block);
  return rows ? markdownTableXml(rows) : runsForLine(block, false);
}

/** One <w:p> paragraph per line, run in italic when it's a placeholder. */
function paragraphsFor(text: string, italic: boolean): string {
  return textBlocks(text)
    .map((line) => runsForLine(line, italic))
    .join("");
}

const NEEDS_MARKER_RE = /\[NEEDS:[^\]]*\]/g;

/** Rebeka's earlier drafts wrote table content as "label: value" lines; once the table holds it, the line repeats it. */
function withoutTableLines(
  fill: SectionFill | undefined,
  sectionIndex: number,
  values: Record<string, string>,
): SectionFill | undefined {
  const fields = FIELDS_BY_SECTION[sectionIndex];
  if (!fields || !fill?.draftedText || fill.approved) return fill;
  return { ...fill, draftedText: stripLinesCoveredByTables(fill.draftedText, fields, values) };
}

/**
 * Pull every "[NEEDS: ...]" Rebeka's own drafting left inline (see
 * draftPddChapterContent.ts's system prompt) out of a piece of text —
 * used to list the gaps beside the section in PDD Development. The
 * document shows the same markers in place (see fillParagraphLines).
 */
export function extractNeedsMarkers(text: string | null | undefined): string[] {
  if (!text) return [];
  return [...text.matchAll(NEEDS_MARKER_RE)].map((m) => m[0].slice("[NEEDS:".length, -1).trim());
}

/**
 * The document itself carries no trace of which sections are Rebeka's own
 * draft versus a person's confirmed text — Nitzan's own instruction: a
 * PDD that will eventually reach a VVB or Verra should read as one
 * document, not as one with AI fingerprints on part of it. That
 * distinction still exists and still matters — it's tracked in the PDD
 * Readiness Report instead (see buildReadinessReportDocx.ts), which is
 * the internal tracking document, not the submission itself.
 *
 * "[NEEDS: ...]" markers do stay, highlighted (Nitzan, 2026-12-25): taking
 * them out left broken sentences and hid what is still missing. A section
 * is ready to submit when its markers are gone because they were answered.
 */
function fillParagraphLines(fill: SectionFill | undefined): string[] {
  if (fill?.inputText?.trim()) return textBlocks(fill.inputText);
  if (fill?.draftedText?.trim()) return textBlocks(fill.draftedText);
  return [];
}

/**
 * What a section's row puts into the document. A chapter heading has no card in PDD Development, so text stored on
 * it (an early questionnaire answer) can be neither seen nor corrected there, and stays out of the document.
 */
export function sectionFillFor(row: PddSectionStatusRow): SectionFill {
  const shown = hasSectionCard(row, FIELDS_BY_SECTION);
  return {
    inputText: shown && row.status === "answered" ? row.inputText : null,
    draftedText: shown && row.status === "drafted" ? row.draftedText : null,
    approved: row.devApproved,
  };
}

/**
 * The paragraphs a section gets in the document, as plain lines. An image's position counts these, so the screen
 * that offers "after paragraph 3" and the builder that puts it there both read them from here.
 */
export function sectionParagraphs(
  fill: SectionFill | undefined,
  sectionIndex: number,
  formValues: Record<string, string>,
): string[] {
  return fillParagraphLines(withoutTableLines(fill, sectionIndex, formValues));
}

/**
 * Word's spell-check/revision-tracking splits real heading text across
 * many separate <w:r><w:t> runs mid-word — confirmed live: "Capacity
 * Limit Eligibility" lands as five runs, "Capacity " + "L" + "imit " +
 * "E" + "ligibility ", so a plain `indexOf(">Capacity Limit
 * Eligibility<")` never matches even though the heading is right there.
 * This finds the same text tolerating an optional run break — closing
 * and reopening tags — between any two characters, without caring how
 * many runs the real template happens to split it into.
 */
function looseTextIndex(xml: string, text: string): number {
  const runBreak = String.raw`(?:</w:t></w:r><w:r(?:\s[^>]*)?>(?:<w:rPr>(?:(?!</w:rPr>)[\s\S])*</w:rPr>)?<w:t(?:\s[^>]*)?>)?`;
  const pattern = [...text].map((c) => c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(runBreak);
  const m = xml.match(new RegExp(pattern));
  return m ? (m.index ?? -1) : -1;
}

/** Adds one plain paragraph right after a table — pure addition, never a rewrite of what Verra already has there. */
function insertParagraphAfterTable(xml: string, anchorText: string, paragraphText: string): string {
  const anchorIdx = looseTextIndex(xml, anchorText);
  if (anchorIdx === -1) return xml;
  const tblStart = xml.indexOf("<w:tbl>", anchorIdx);
  if (tblStart === -1) return xml;
  const tblEnd = xml.indexOf("</w:tbl>", tblStart) + "</w:tbl>".length;
  return xml.slice(0, tblEnd) + runsForLine(paragraphText, true) + xml.slice(tblEnd);
}

/**
 * Word bookmarks (`<w:bookmarkStart>`/`<w:bookmarkEnd>`, id-paired) are used
 * throughout Verra's real template for internal cross-references inside the
 * guidance text this build now drops section by section — dropping a
 * paragraph that opens or closes a bookmark whose partner survives
 * elsewhere leaves an unpaired id, which is invalid OOXML: Word tolerates
 * it silently, but Google Drive's docx-to-Doc converter rejects the whole
 * upload with a bare 400 (confirmed live — 164 balanced pairs in the
 * template, 5 unmatched starts and 9 unmatched ends after a real section
 * strip). A dropped bookmark's target is guidance text nobody reads in the
 * filled document anyway, so the fix is simply: any id missing its partner
 * loses its other half too.
 */
function stripOrphanedBookmarks(xml: string): string {
  const starts = new Set([...xml.matchAll(/<w:bookmarkStart[^>]*\sw:id="(\d+)"[^>]*\/>/g)].map((m) => m[1]));
  const ends = new Set([...xml.matchAll(/<w:bookmarkEnd[^>]*\sw:id="(\d+)"[^>]*\/>/g)].map((m) => m[1]));
  return xml
    .replace(/<w:bookmarkStart[^>]*\sw:id="(\d+)"[^>]*\/>/g, (full, id) => (ends.has(id) ? full : ""))
    .replace(/<w:bookmarkEnd[^>]*\sw:id="(\d+)"[^>]*\/>/g, (full, id) => (starts.has(id) ? full : ""));
}

/** PNG header: width/height are big-endian uint32 at fixed offsets (IHDR always comes first). */
function pngDimensions(buf: Buffer): { width: number; height: number } {
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

/** Next unused numeric rId in a document.xml.rels — so a new relationship can't collide with an existing one. */
function nextRelationshipId(relsXml: string): string {
  const ids = [...relsXml.matchAll(/Id="rId(\d+)"/g)].map((m) => Number(m[1]));
  return `rId${(ids.length ? Math.max(...ids) : 0) + 1}`;
}

function buildDrawingXml(relId: string, widthEmu: number, heightEmu: number, docPrId: number, name: string): string {
  return (
    `<w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0">` +
    `<wp:extent cx="${widthEmu}" cy="${heightEmu}" /><wp:effectExtent l="0" t="0" r="0" b="0" />` +
    `<wp:docPr id="${docPrId}" name="${escapeXml(name)}" />` +
    `<wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" /></wp:cNvGraphicFramePr>` +
    `<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
    `<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
    `<pic:nvPicPr><pic:cNvPr id="${docPrId}" name="${escapeXml(name)}" /><pic:cNvPicPr /></pic:nvPicPr>` +
    `<pic:blipFill><a:blip r:embed="${relId}" /><a:stretch><a:fillRect /></a:stretch></pic:blipFill>` +
    `<pic:spPr><a:xfrm><a:off x="0" y="0" /><a:ext cx="${widthEmu}" cy="${heightEmu}" /></a:xfrm>` +
    `<a:prstGeom prst="rect"><a:avLst /></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>`
  );
}

/** One image as a centred paragraph, with its numbered caption under it when it has one. */
function imageXml(img: PlacedImage, relId: string, docPrId: number, figureNumber: number | null): string {
  const { cx, cy } = imageExtent(img);
  // The name sits in an XML attribute, where a quote would end it.
  const drawing = buildDrawingXml(relId, cx, cy, docPrId, (img.caption || "Image").replace(/"/g, "'"));
  const keepWithCaption = figureNumber === null ? "" : "<w:keepNext />";
  const picture = `<w:p><w:pPr>${keepWithCaption}<w:jc w:val="center" /></w:pPr><w:r>${drawing}</w:r></w:p>`;
  if (figureNumber === null) return picture;
  return (
    picture +
    `<w:p><w:pPr><w:pStyle w:val="Caption" /><w:jc w:val="center" /></w:pPr>` +
    `<w:r><w:t xml:space="preserve">${escapeXml(`Figure ${figureNumber}: ${img.caption}`)}</w:t></w:r></w:p>`
  );
}

function tableCell(text: string, opts: { navy?: boolean; widthDxa: number }): string {
  const shd = opts.navy ? `<w:shd w:val="clear" w:fill="1F3864" />` : "";
  const rPr = opts.navy ? `<w:rPr><w:b/><w:color w:val="FFFFFF" /></w:rPr>` : "";
  return (
    `<w:tc><w:tcPr><w:tcW w:w="${opts.widthDxa}" w:type="dxa" />${shd}</w:tcPr>` +
    `<w:p><w:r>${rPr}<w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r></w:p></w:tc>`
  );
}

function tableRow(label: string, value: string): string {
  return `<w:tr>${tableCell(label, { navy: true, widthDxa: 2500 })}${tableCell(value, { widthDxa: 6800 })}</w:tr>`;
}

function buildMetadataTableXml(facts: CoverPageFacts): string {
  const requestLines = REQUEST_TYPES.map(
    (label, i) => `${facts.requestTypeChecked === i ? "☒" : "☐"} ${label}`,
  ).join("\n");
  const requestValueCell =
    `<w:tc><w:tcPr><w:tcW w:w="6800" w:type="dxa" /></w:tcPr>${paragraphsFor(requestLines, false)}</w:tc>`;
  const requestRow = `<w:tr>${tableCell("Request type", { navy: true, widthDxa: 2500 })}${requestValueCell}</w:tr>`;

  return (
    `<w:tbl><w:tblPr><w:tblW w:w="9300" w:type="dxa" /><w:tblBorders>` +
    `<w:top w:val="single" w:sz="4" w:color="D9D9D9" /><w:left w:val="single" w:sz="4" w:color="D9D9D9" />` +
    `<w:bottom w:val="single" w:sz="4" w:color="D9D9D9" /><w:right w:val="single" w:sz="4" w:color="D9D9D9" />` +
    `<w:insideH w:val="single" w:sz="4" w:color="D9D9D9" /><w:insideV w:val="single" w:sz="4" w:color="D9D9D9" />` +
    `</w:tblBorders></w:tblPr><w:tblGrid><w:gridCol w:w="2500" /><w:gridCol w:w="6800" /></w:tblGrid>` +
    tableRow("Project name", facts.projectName) +
    tableRow("Project ID", facts.projectIdDisplay) +
    tableRow("Crediting period start", facts.creditingStartDisplay) +
    tableRow("Crediting period end", facts.creditingEndDisplay) +
    tableRow("Document completion date", facts.documentCompletionDateDisplay) +
    tableRow("Document version", facts.documentVersion) +
    requestRow +
    `</w:tbl>`
  );
}

/** A paragraph in which the template only tells the author what to do. A question stays: its answer follows it. */
function isInstruction(chunk: string): boolean {
  const paragraph = chunk.slice(0, chunk.indexOf("</w:p>"));
  const text = [...paragraph.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)].map((m) => m[1]).join("");
  // Mostly its own style; some are ordinary paragraphs set in italics.
  const styled = /<w:pStyle w:val="Instruction"\s*\/>/.test(paragraph) || /<w:r[ >](?:(?!<\/w:r>)[\s\S])*<w:i \/>/.test(paragraph);
  return styled && !paragraph.includes("<w14:checkbox>") && !/\?\s*$/.test(text);
}

/** A new appendix heading that looks like the template's own. */
function appendixHeading(templateHeading: string, title: string): string {
  const pPr = templateHeading.match(/<w:pPr>[\s\S]*?<\/w:pPr>/)?.[0] ?? "";
  return `<w:p>${pPr}<w:r><w:t xml:space="preserve">${escapeXml(title)}</w:t></w:r></w:p>`;
}

export async function buildPddDocxFromTemplate(
  templateBuffer: Buffer,
  sectionFills: Map<number, SectionFill>,
  coverPage: CoverPageFacts,
  ghgNote: string | null = null,
  formValues: Record<string, string> = {},
  images: PlacedImage[] = [],
): Promise<Buffer> {
  const entries = readZip(templateBuffer);
  const docEntry = entries.find((e) => e.name === "word/document.xml");
  if (!docEntry) throw new Error("buildPddDocxFromTemplate: word/document.xml not found in the template.");
  // Tables and checkboxes are filled on the untouched template, where their positions are known.
  // Some of its tables float, so text placed next to them would wrap into the margin: they become ordinary ones.
  const xml = applyForm(docEntry.data.toString("utf8"), formValues).replace(/<w:tblpPr [^>]*\/>/g, "");

  const relsEntry = entries.find((e) => e.name === "word/_rels/document.xml.rels");
  if (!relsEntry) throw new Error("buildPddDocxFromTemplate: word/_rels/document.xml.rels not found in the template.");
  const relsXml = relsEntry.data.toString("utf8");

  // chunks[0] is everything before the first <w:p (namespace decls, body open
  // tag). chunks[1..] each start with one paragraph's own <w:p ...> — except
  // the LAST chunk, which also carries whatever follows the final paragraph
  // (a trailing <w:sectPr>, </w:body>, </w:document>) glued onto its end,
  // since that content is not itself a <w:p> and so never starts a new split.
  const chunks = xml.split(/(?=<w:p[ >])/);

  // Find where the real content starts (the first Heading1/Title paragraph —
  // "1 Project Details") and capture Verra's own logo paragraph along the
  // way, so it can be reused verbatim on the new title page.
  let firstHeadingIdx = -1;
  let vcsLogoParagraphXml = "";
  for (let i = 1; i < chunks.length; i++) {
    const styleMatch = chunks[i].match(/<w:pStyle w:val="([^"]+)"\s*\/>/);
    if (headingLevel(styleMatch?.[1] ?? null) !== null) {
      firstHeadingIdx = i;
      break;
    }
    if (!vcsLogoParagraphXml && /<w:drawing>/.test(chunks[i])) vcsLogoParagraphXml = chunks[i];
  }
  if (firstHeadingIdx === -1) {
    throw new Error("buildPddDocxFromTemplate: no heading found in the template — cannot locate where the front matter ends.");
  }
  if (!vcsLogoParagraphXml) {
    throw new Error("buildPddDocxFromTemplate: no logo image found in the template's front matter to reuse.");
  }
  // Drop bookmarkStart/End tied to the front matter's own Table of Contents
  // fields — those fields are being deleted along with the rest of the
  // front matter, so their bookmark targets would otherwise be orphaned.
  vcsLogoParagraphXml = vcsLogoParagraphXml.replace(/<w:bookmarkStart[^>]*\/>|<w:bookmarkEnd[^>]*\/>/g, "");

  const logoRelId = nextRelationshipId(relsXml);
  // The images take the relationship ids after the logo's. Figures are numbered in reading order.
  const firstImageRelNumber = Number(logoRelId.slice("rId".length)) + 1;
  let figures = 0;
  const placedImages = inDocumentOrder(images).map((img, i) => {
    const relId = `rId${firstImageRelNumber + i}`;
    return {
      sectionIndex: img.sectionIndex,
      position: img.position,
      relId,
      mediaName: `pdd-image-${i + 1}.${img.mimeType === "image/png" ? "png" : "jpeg"}`,
      data: img.data,
      xml: imageXml(img, relId, 9100 + i, img.caption ? ++figures : null),
    };
  });
  const logoDims = pngDimensions(coverPage.logoPngBuffer);
  const logoWidthEmu = 2743200; // 3 inches
  const logoHeightEmu = Math.round(logoWidthEmu * (logoDims.height / logoDims.width));
  const carboNatureLogoDrawing = buildDrawingXml(logoRelId, logoWidthEmu, logoHeightEmu, 9001, "CarboNature logo");

  const coverPageXml =
    vcsLogoParagraphXml +
    `<w:p />` +
    `<w:p><w:pPr><w:pStyle w:val="TemplateTitle" /></w:pPr><w:r><w:t xml:space="preserve">${escapeXml(coverPage.projectName)}</w:t></w:r></w:p>` +
    `<w:p />` +
    `<w:p><w:pPr><w:jc w:val="center" /></w:pPr><w:r>${carboNatureLogoDrawing}</w:r></w:p>` +
    `<w:p />` +
    buildMetadataTableXml(coverPage) +
    `<w:p />`;

  // Every real Verra table stays — Nitzan's own instruction after seeing
  // tables vanish and page layout break in the generated doc: the
  // template's structure must stay identical to the original, whether or
  // not a section has a real answer yet. Only plain instructional
  // paragraphs (no table) are ever dropped now. A table's opening
  // <w:tbl>/<w:tr>/<w:tc> tags land wherever the split fell right before
  // it (often glued onto a heading chunk), so this first pass marks the
  // table's *entire* span — open chunk through close chunk — as kept,
  // before the real pass decides anything; a table cannot straddle a
  // heading, so each span is self-contained.
  const forceKeepTableSpan = new Array<boolean>(chunks.length).fill(false);
  const opensTable = new Array<boolean>(chunks.length).fill(false);
  {
    let depth = 0;
    let spanStart = -1;
    for (let i = firstHeadingIdx; i < chunks.length; i++) {
      const chunk = chunks[i];
      const tblOpens = (chunk.match(/<w:tbl>/g) ?? []).length;
      const tblCloses = (chunk.match(/<\/w:tbl>/g) ?? []).length;
      if (depth === 0 && tblOpens > tblCloses) {
        spanStart = i;
        opensTable[i] = true;
      }
      depth = Math.max(0, depth + tblOpens - tblCloses);
      if (depth === 0 && spanStart !== -1) {
        for (let j = spanStart; j <= i; j++) forceKeepTableSpan[j] = true;
        spanStart = -1;
      }
    }
  }

  // A real Word checkbox control (`<w14:checkbox>`) is a form field, not
  // disposable guidance text — confirmed live as the actual root cause
  // behind "Rebeka never marks the Eligibility checkboxes": those
  // checkboxes sit in bare paragraphs, not inside a `<w:tbl>`, so before
  // this they were being wiped along with ordinary guidance prose the
  // moment a section had any fill at all — drafted text replaced them
  // outright rather than sitting alongside them. One drafted section
  // (Capacity Limit Eligibility) even shows the model writing out its
  // own fake "☒ No" inside plain prose, the closest it could get without
  // a real control to act on. Keeping every checkbox paragraph, exactly
  // like every table, fixes that at the root instead of per section.
  const forceKeepCheckboxParagraph = new Array<boolean>(chunks.length).fill(false);
  for (let i = firstHeadingIdx; i < chunks.length; i++) {
    if (chunks[i].includes("<w14:checkbox>")) forceKeepCheckboxParagraph[i] = true;
  }
  // A checkbox with no question above it reads as noise — Verra's own
  // template always puts the question in the plain paragraph directly
  // before the checkbox paragraph, so keeping exactly that one neighbor
  // (from a snapshot, not the growing array, so this adds one sentence
  // per checkbox rather than cascading back through the whole section)
  // restores "question, then its answer" instead of a bare run of boxes.
  const checkboxChunkSnapshot = forceKeepCheckboxParagraph.slice();
  for (let i = firstHeadingIdx + 1; i < chunks.length; i++) {
    if (checkboxChunkSnapshot[i] && !forceKeepTableSpan[i - 1]) forceKeepCheckboxParagraph[i - 1] = true;
  }

  let sectionIndex = -1;
  const out: string[] = [chunks[0], coverPageXml];
  let pendingInject: string | null = null;
  // The template's spare "Appendix X" is only there to be copied: with nothing in it, it is left out whole.
  let spareAppendixHeading: string | null = null;
  let omitSection = false;

  const flushPending = () => {
    if (pendingInject) {
      if (pendingInject.startsWith("<w:tbl>") && out[out.length - 1].endsWith("</w:tbl>")) out.push(TABLE_SPACER);
      out.push(pendingInject);
      pendingInject = null;
    }
  };

  for (let i = firstHeadingIdx; i < chunks.length; i++) {
    let chunk = chunks[i];
    const styleMatch = chunk.match(/<w:pStyle w:val="([^"]+)"\s*\/>/);
    const level = headingLevel(styleMatch?.[1] ?? null);
    // A mid-body <w:sectPr> is a section-break marker (Verra's template
    // uses these for landscape tables) — dropping it desyncs the
    // document's section count from its own header/footer references,
    // which OOXML validators (Google Drive's docx importer, confirmed
    // live) reject outright. Keep the whole paragraph even though it is
    // not a heading; only an instruction's own words come out of it below.
    const carriesSectionBreak = /<w:sectPr[ >]/.test(chunk);
    const carriesTable = forceKeepTableSpan[i];
    const carriesCheckbox = forceKeepCheckboxParagraph[i];

    if (level !== null) {
      // A heading paragraph ends what came before — emit whatever was
      // queued for it. Only a heading with a title starts a new section
      // (see sectionHeadingTitle): an empty one is just a section break.
      flushPending();
      if (sectionHeadingTitle(chunk) !== null) {
        sectionIndex++;
        const { top, body } = placeImages(
          sectionParagraphs(sectionFills.get(sectionIndex), sectionIndex, formValues).map(blockXml),
          placedImages.filter((img) => img.sectionIndex === sectionIndex),
        );
        if (sectionHeadingTitle(chunk)!.startsWith("Appendix X:")) {
          spareAppendixHeading = chunk;
          omitSection = !top && !body;
        }
        chunk = insertAfterHeading(chunk, top);
        pendingInject = body;
      }
    }

    // An instruction that carries a section break leaves only the break.
    if (carriesSectionBreak && !carriesTable && isInstruction(chunk)) chunk = chunk.replace(/<w:r[ >][\s\S]*?<\/w:r>/g, "");
    // The paragraph right before a table shares its chunk. When it is the template's instruction, only the table stays.
    if (opensTable[i] && !carriesSectionBreak && isInstruction(chunk)) {
      chunk = chunk.slice(chunk.indexOf("</w:p>") + "</w:p>".length);
      if (out[out.length - 1].endsWith("</w:tbl>")) out.push(TABLE_SPACER);
    }
    const keep = !omitSection && (level !== null || carriesSectionBreak || carriesTable || carriesCheckbox);

    // The last chunk carries trailing non-paragraph XML after its own
    // </w:p> (typically a body-level <w:sectPr>...). Split that off so
    // the pending injection lands before it, not after </w:body>.
    if (i === chunks.length - 1) {
      const sectPrIdx = chunk.indexOf("<w:sectPr");
      const bodyCloseIdx = chunk.indexOf("</w:body>");
      const cut = sectPrIdx !== -1 ? sectPrIdx : bodyCloseIdx !== -1 ? bodyCloseIdx : chunk.length;
      // A heading is kept verbatim; a guidance chunk (level === null) is
      // dropped unless it carries a section break or sits inside a table
      // that must stay whole — its replacement is whatever flushPending()
      // emits next.
      if (keep) out.push(chunk.slice(0, cut));
      flushPending();
      if (formValues[REFERENCES_FIELD_ID]?.trim() && spareAppendixHeading) {
        out.push(
          appendixHeading(spareAppendixHeading, `Appendix ${omitSection ? 3 : 4}: References`),
          textBlocks(formValues[REFERENCES_FIELD_ID]).map(blockXml).join(""),
        );
      }
      out.push(chunk.slice(cut));
    } else if (keep) {
      out.push(chunk);
    }
    // else: a guidance/table chunk belonging to the current section —
    // dropped, not forwarded. Its replacement is queued in pendingInject
    // and lands when the next heading triggers flushPending().
  }

  const docXml = stripOrphanedBookmarks(out.join(""));
  const newDocXml = ghgNote ? insertParagraphAfterTable(docXml, "Summary of Estimated Reductions and Removals", ghgNote) : docXml;
  const newRelsXml = relsXml.replace(
    "</Relationships>",
    `<Relationship Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/carbonature-logo.png" Id="${logoRelId}" />` +
      placedImages
        .map(
          (img) =>
            `<Relationship Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${img.mediaName}" Id="${img.relId}" />`,
        )
        .join("") +
      `</Relationships>`,
  );

  const newEntries = entries
    .map((e) => {
      if (e.name === "word/document.xml") return { name: e.name, data: Buffer.from(newDocXml, "utf8") };
      if (e.name === "word/_rels/document.xml.rels") return { name: e.name, data: Buffer.from(newRelsXml, "utf8") };
      return e;
    })
    .concat([{ name: "word/media/carbonature-logo.png", data: coverPage.logoPngBuffer }])
    .concat(placedImages.map((img) => ({ name: `word/media/${img.mediaName}`, data: img.data })));

  return createZip(newEntries);
}
