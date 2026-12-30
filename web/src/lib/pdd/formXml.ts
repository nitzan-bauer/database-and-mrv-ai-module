/**
 * Reads the fields of the Verra template's tables and checkboxes out of word/document.xml, and writes values
 * back into the same places. Pure, so both directions are tested against the real template.
 */
import { CHOICE_SPECS, TABLE_SPECS, TEMPLATE_TABLE_COUNT, type FormFiller, type TableSpec } from "./formSpec.ts";
import { sectionHeadingTitle, setCheckboxById } from "./templateXml.ts";

export interface FormColumn {
  label: string;
  hint?: string;
  options?: string[];
}

export type FormField = { id: string; sectionIndex: number; label: string; fill: FormFiller } & (
  | { kind: "text"; hint?: string; options?: string[] }
  | { kind: "list"; columns: FormColumn[] }
  | { kind: "choice"; options: string[] }
);

// The indent is stated because one table style (section 3.3's) indents every paragraph that does not say otherwise.
const STYLE = '<w:pPr><w:pStyle w:val="TableText" /><w:ind w:left="0" /></w:pPr>';

function escapeXml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function unescapeXml(s: string): string {
  return s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
}

function textOf(xml: string): string {
  const text = [...xml.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)].map((m) => m[1]).join("");
  return unescapeXml(text).replace(/\s+/g, " ").trim();
}

/** Where the first section starts — the front matter before it never reaches the document. */
function bodyStart(xml: string): number {
  const at = xml.search(/<w:pStyle w:val="(Title|Heading\d)"\s*\/>/);
  return at === -1 ? 0 : xml.lastIndexOf("<w:p ", at);
}

/** Top-level tables from the first section on, as [start, end) offsets. */
export function templateTables(xml: string): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  const tag = /<w:tbl>|<\/w:tbl>/g;
  tag.lastIndex = bodyStart(xml);
  let depth = 0;
  let start = 0;
  let m: RegExpExecArray | null;
  while ((m = tag.exec(xml))) {
    if (m[0] === "<w:tbl>") {
      if (depth === 0) start = m.index;
      depth++;
    } else if (depth > 0 && --depth === 0) {
      spans.push([start, tag.lastIndex]);
    }
  }
  return spans;
}

/** Heading offsets in order, so a position can be traced to its section. */
function sectionLocator(xml: string): (offset: number) => number {
  const starts: number[] = [];
  let offset = 0;
  for (const chunk of xml.split(/(?=<w:p[ >])/)) {
    if (sectionHeadingTitle(chunk) !== null) starts.push(offset);
    offset += chunk.length;
  }
  return (at) => {
    let i = -1;
    while (i + 1 < starts.length && starts[i + 1] < at) i++;
    return i;
  };
}

const rowsOf = (table: string): string[] => table.match(/<w:tr[ >][\s\S]*?<\/w:tr>/g) ?? [];
const cellsOf = (row: string): string[] => row.match(/<w:tc>[\s\S]*?<\/w:tc>/g) ?? [];
const hasCheckbox = (cell: string) => cell.includes("<w14:checkbox>");
const isMergedContinuation = (cell: string) => /<w:vMerge(?![^>]*w:val="restart")[^>]*\/>/.test(cell);

function dropdownOptions(cell: string): string[] | undefined {
  const items = [...cell.matchAll(/<w:listItem w:displayText="([^"]*)"/g)].map((m) => unescapeXml(m[1]).trim()).filter(Boolean);
  return items.length ? items : undefined;
}

/** The instruction or example the template put in a cell — what it expects there. */
function hintOf(cell: string): string | undefined {
  const text = textOf(cell);
  return text && !/^(choose an item\.|\.+|…+)$/i.test(text) ? text.slice(0, 600) : undefined;
}

const tcPrOf = (cell: string) => cell.match(/<w:tcPr>[\s\S]*?<\/w:tcPr>|<w:tcPr\s*\/>/)?.[0] ?? "";

function paragraphsOf(value: string): string {
  return value
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .map((l) => {
      // A gap marker is highlighted, as in the sections' text (injectPddTemplate.ts).
      const runs = l.trim().split(/(\[NEEDS:[^\]]*\]?)/).filter(Boolean).map((text) => {
        const rPr = text.startsWith("[NEEDS:") ? '<w:rPr><w:highlight w:val="yellow"/></w:rPr>' : "";
        return `<w:r>${rPr}<w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r>`;
      });
      return `<w:p>${STYLE}${runs.join("")}</w:p>`;
    })
    .join("");
}

/** The same cell (width, shading, merge) holding only this value. */
function cellWith(cell: string, value: string): string {
  return `<w:tc>${tcPrOf(cell)}${paragraphsOf(value) || `<w:p>${STYLE}</w:p>`}</w:tc>`;
}

/** A cell with checkboxes keeps its questions and boxes, loses Verra's instructions, and takes any words after them. */
function checkboxCellWith(cell: string, value: string): string {
  const paragraphs = cell.match(/<w:p[ >][\s\S]*?<\/w:p>|<w:p\s*\/>/g) ?? [];
  const kept = paragraphs.filter((p) => hasCheckbox(p) || /\?$|^Select /.test(textOf(p)));
  return `<w:tc>${tcPrOf(cell)}${kept.join("")}${paragraphsOf(value)}</w:tc>`;
}

interface CellTarget {
  row: number;
  col: number;
  id: string;
  label: string;
}

/** The single-value cells of a table (everything except list rows), with the label each one answers. */
function cellTargets(spec: TableSpec, rows: string[]): CellTarget[] {
  const target = (row: number, col: number, label: string): CellTarget => ({ row, col, id: `t${spec.n}.r${row}c${col}`, label });
  const out: CellTarget[] = [];
  if (spec.kind === "pairs" || (spec.kind === "list" && spec.tail)) {
    const from = spec.kind === "pairs" ? (spec.from ?? 0) : rows.length - spec.tail!;
    rows.forEach((row, r) => {
      const cells = cellsOf(row);
      if (r < from || cells.length < 2 || (spec.kind === "pairs" && spec.skipRows?.includes(r))) return;
      const col = cells.length - 1;
      if (!hasCheckbox(cells[col])) out.push(target(r, col, textOf(cells[0])));
      else if (spec.kind === "pairs" && spec.details?.[r]) out.push(target(r, col, spec.details[r]));
    });
  }
  if (spec.kind === "box") out.push(target(1, 0, spec.label ?? textOf(rows[0])));
  if (spec.kind === "list" && spec.titleCell) out.push(target(0, 0, "Methodology, module, or tool"));
  if (spec.kind === "matrix") {
    const header = cellsOf(rows[0]);
    // T58's first header cell spans two columns, so headers are matched from the right.
    const headerFor = (col: number, width: number) => textOf(header[header.length - (width - col)] ?? "");
    const carried: Record<number, string> = {};
    rows.forEach((row, r) => {
      if (r === 0) return;
      const cells = cellsOf(row);
      for (const col of [...spec.labelCols, ...(spec.contextCols ?? [])].sort((a, b) => a - b)) {
        if (cells[col] && textOf(cells[col])) carried[col] = textOf(cells[col]);
      }
      const name = [...spec.labelCols, ...(spec.contextCols ?? [])]
        .sort((a, b) => a - b)
        .map((col) => carried[col])
        .filter(Boolean)
        .join(" / ");
      cells.forEach((cell, col) => {
        if (spec.labelCols.includes(col) || isMergedContinuation(cell) || hasCheckbox(cell)) return;
        out.push(target(r, col, `${name} — ${headerFor(col, cells.length)}`));
      });
    });
  }
  return out;
}

function listColumns(rows: string[], headerRows: number): FormColumn[] {
  const first = cellsOf(rows[headerRows] ?? "");
  return cellsOf(rows[headerRows - 1]).map((cell, i) => ({
    label: textOf(cell),
    hint: hintOf(first[i] ?? ""),
    options: dropdownOptions(first[i] ?? ""),
  }));
}

/** Every field of the template's tables and checkboxes, in document order. */
export function deriveFields(xml: string): FormField[] {
  const spans = templateTables(xml);
  if (spans.length !== TEMPLATE_TABLE_COUNT) {
    throw new Error(`PDD form: the template has ${spans.length} tables, formSpec.ts describes ${TEMPLATE_TABLE_COUNT}.`);
  }
  const sectionAt = sectionLocator(xml);
  const found: Array<{ at: number; field: FormField }> = [];

  for (const spec of TABLE_SPECS) {
    if (spec.kind === "guidance") continue;
    const [start, end] = spans[spec.n - 1];
    const rows = rowsOf(xml.slice(start, end));
    const sectionIndex = sectionAt(start);
    const fill = spec.fill ?? "ai";
    if (spec.kind === "list") {
      const columns = listColumns(rows, spec.headerRows ?? 1);
      found.push({
        at: start,
        field: { id: `t${spec.n}`, sectionIndex, kind: "list", fill, columns, label: `Table: ${columns.map((c) => c.label).join(" | ")}` },
      });
    }
    for (const t of cellTargets(spec, rows)) {
      const cell = cellsOf(rows[t.row])[t.col];
      found.push({
        at: start,
        field: { id: t.id, sectionIndex, kind: "text", fill, label: t.label, hint: hintOf(cell), options: dropdownOptions(cell) },
      });
    }
  }

  for (const choice of CHOICE_SPECS) {
    const realId = choice.ids.find((id) => id !== "plain")!;
    const at = xml.indexOf(`<w:id w:val="${realId}"`);
    if (at === -1) throw new Error(`PDD form: checkbox ${realId} is not in the template.`);
    found.push({
      at,
      field: {
        id: `cb${realId}`,
        sectionIndex: sectionAt(at),
        kind: "choice",
        fill: choice.fill ?? "ai",
        label: choice.question,
        options: choice.options,
      },
    });
  }

  return found.sort((a, b) => a.at - b.at).map((f) => f.field);
}

/** A list value is stored as a JSON array of rows; anything else reads as no rows. */
export function parseRows(value: string | undefined): string[][] {
  if (!value?.trim()) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(Array.isArray)
      .map((row) => (row as unknown[]).map((c) => (c === null || c === undefined ? "" : String(c))))
      .filter((row) => row.some((c) => c.trim()));
  } catch {
    return [];
  }
}

const NAVY = "2B3957";
// What may follow <w:color> inside a run's properties: Word requires this order.
const AFTER_COLOR = /<w:(?:spacing|w|kern|position|sz|szCs|highlight|u|effect|bdr|shd|fitText|vertAlign|rtl|cs|em|lang|eastAsianLayout|specVanish|oMath)[ />]/;

function whiteRun(run: string): string {
  const color = '<w:color w:val="FFFFFF" />';
  const rPr = run.match(/<w:rPr>([\s\S]*?)<\/w:rPr>/);
  if (!rPr) return run.replace(/^<w:r(?: [^>]*)?>/, (open) => `${open}<w:rPr>${color}</w:rPr>`);
  const props = rPr[1].replace(/<w:color [^>]*\/>/g, "");
  const at = props.search(AFTER_COLOR);
  const next = at === -1 ? props + color : props.slice(0, at) + color + props.slice(at);
  return run.replace(rPr[0], () => `<w:rPr>${next}</w:rPr>`);
}

/**
 * States the white text of the navy label cells on the text itself. The template leaves it to the table style's
 * first-column rule, which Word follows and other viewers may not: there the labels came out black on navy.
 */
function whiteLabels(table: string): string {
  const look = table.match(/<w:tblLook [^>]*>/)?.[0] ?? "";
  const dark = /<w:tblStyle w:val="GridTable5Dark-Accent21?"/.test(table);
  const firstRow = dark && look.includes('w:firstRow="1"');
  const firstColumn = dark && look.includes('w:firstColumn="1"');
  let r = -1;
  return table.replace(/<w:tr[ >][\s\S]*?<\/w:tr>/g, (row) => {
    r++;
    let c = -1;
    return row.replace(/<w:tc>[\s\S]*?<\/w:tc>/g, (cell) => {
      c++;
      const fill = tcPrOf(cell).match(/<w:shd [^>]*w:fill="(\w+)"/)?.[1];
      const navy = fill && fill !== "auto" ? fill.toUpperCase() === NAVY : (firstRow && r === 0) || (firstColumn && c === 0);
      return navy ? cell.replace(/<w:r[ >][\s\S]*?<\/w:r>/g, whiteRun) : cell;
    });
  });
}

/** Fixed column widths, for a table whose own leave words broken in the middle. */
function withWidths(table: string, widths: number[]): string {
  const grid = `<w:tblGrid>${widths.map((w) => `<w:gridCol w:w="${w}" />`).join("")}</w:tblGrid>`;
  return table
    .replace(/<w:tblGrid>[\s\S]*?<\/w:tblGrid>/, grid)
    .replace(/<w:tblLook /, '<w:tblLayout w:type="fixed" /><w:tblLook ')
    .replace(/<w:tr[ >][\s\S]*?<\/w:tr>/g, (row) => {
      let col = 0;
      return row.replace(/<w:tc>[\s\S]*?<\/w:tc>/g, (cell) => {
        const span = Number(tcPrOf(cell).match(/<w:gridSpan w:val="(\d+)"/)?.[1] ?? 1);
        const width = widths.slice(col, col + span).reduce((a, b) => a + b, 0);
        col += span;
        return cell.replace(/<w:tcW [^>]*>/, `<w:tcW w:w="${width}" w:type="dxa" />`);
      });
    });
}

function fillTable(spec: TableSpec, table: string, values: Record<string, string>): string {
  if (spec.kind === "guidance") return "";
  const rows = rowsOf(table);
  const cells = rows.map(cellsOf);
  const targets = cellTargets(spec, rows);

  const rebuild = (row: string, next: string[]) => {
    const trPr = row.match(/<w:trPr>[\s\S]*?<\/w:trPr>|<w:trPr\s*\/>/)?.[0] ?? "";
    return `<w:tr>${trPr}${next.join("")}</w:tr>`;
  };
  const outRows = rows.map((row, r) => {
    const own = targets.filter((t) => t.row === r);
    // A "…" row that holds no field (the spec skips it) is emptied, label and all.
    if (spec.kind === "pairs" && r === 2 && spec.skipRows?.includes(2)) return rebuild(row, cells[r].map((c) => cellWith(c, "")));
    if (!own.length && !cells[r].some(hasCheckbox)) return row;
    return rebuild(
      row,
      cells[r].map((cell, col) => {
        const t = own.find((x) => x.col === col);
        const value = t ? (values[t.id] ?? "") : "";
        // The label column's own box (T77 "Purpose of data") is part of the label, not an answer.
        if (hasCheckbox(cell)) return col === 0 && cells[r].length > 1 ? cell : checkboxCellWith(cell, value);
        return t ? cellWith(cell, value) : cell;
      }),
    );
  });

  if (spec.kind === "list") {
    const header = spec.headerRows ?? 1;
    const tail = spec.tail ?? 0;
    const model = cells[header];
    const listed = parseRows(values[`t${spec.n}`]);
    // With nothing to list, one empty row stays: the template's examples never reach the document.
    const body = (listed.length ? listed : [[]]).map((values_) =>
      rebuild(rows[header], model.map((cell, col) => cellWith(cell, values_[col] ?? ""))),
    );
    outRows.splice(header, rows.length - header - tail, ...body);
  }

  const open = table.slice(0, table.indexOf(rows[0]));
  const filled = whiteLabels(`${open}${outRows.join("")}</w:tbl>`);
  return spec.widths ? withWidths(filled, spec.widths) : filled;
}

/** The "☐ Yes" that is plain text rather than a control, in the same paragraph as control `id`. */
function tickPlainGlyph(xml: string, id: string): string {
  const at = xml.indexOf(`<w:id w:val="${id}"`);
  if (at === -1) return xml;
  const paragraph = Math.max(xml.lastIndexOf("<w:p ", at), xml.lastIndexOf("<w:p>", at));
  const glyph = xml.indexOf("<w:t>☐</w:t>", paragraph);
  if (glyph === -1 || glyph > at) return xml;
  return `${xml.slice(0, glyph)}<w:t>☒</w:t>${xml.slice(glyph + "<w:t>☐</w:t>".length)}`;
}

/**
 * Writes every value into the template. A field without a value is left empty — the template's instructions and
 * examples are removed from fill cells either way, and its guidance tables are deleted.
 */
export function applyForm(xml: string, values: Record<string, string>): string {
  const spans = templateTables(xml);
  if (spans.length !== TEMPLATE_TABLE_COUNT) {
    throw new Error(`PDD form: the template has ${spans.length} tables, formSpec.ts describes ${TEMPLATE_TABLE_COUNT}.`);
  }
  let out = xml;
  // Last table first, so the earlier offsets stay valid.
  for (let i = TABLE_SPECS.length - 1; i >= 0; i--) {
    const spec = TABLE_SPECS[i];
    const [start, end] = spans[spec.n - 1];
    out = out.slice(0, start) + fillTable(spec, out.slice(start, end), values) + out.slice(end);
  }

  for (const choice of CHOICE_SPECS) {
    const realId = choice.ids.find((id) => id !== "plain")!;
    const selected = choice.options.indexOf(values[`cb${realId}`] ?? "");
    if (selected === -1) continue;
    const id = choice.ids[selected];
    out = id === "plain" ? tickPlainGlyph(out, realId) : setCheckboxById(out, id, true);
  }
  return out;
}
