/**
 * How a section's text is cut into the blocks the document gets: one per line, and one per whole markdown table.
 * No imports, so it is testable on its own.
 */

const isSeparator = (line: string) => /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?$/.test(line.trim()) && line.includes("-");
const isRow = (line: string) => /^\s*\|.*\|\s*$/.test(line);

function cellsOf(line: string): string[] {
  return line
    .trim()
    .slice(1, -1)
    .split(/(?<!\\)\|/)
    .map((cell) => cell.replace(/\\\|/g, "|").trim());
}

/** A lone pipe row is not a table: it becomes a plain "label: value" line. */
function flattenRow(line: string): string {
  const cells = cellsOf(line).filter(Boolean);
  return cells.length === 2 ? `${cells[0]}: ${cells[1]}` : cells.join(" — ");
}

/**
 * The blocks of a text, in order. A table stays one block (its rows joined by line breaks), so an image's
 * "after paragraph n" counts it once, on the screen and in the document alike.
 */
export function textBlocks(text: string): string[] {
  const out: string[] = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (!isRow(lines[i])) {
      if (lines[i].trim() && !(lines[i].includes("|") && isSeparator(lines[i]))) out.push(lines[i]);
      continue;
    }
    const rows: string[] = [];
    for (; i < lines.length && isRow(lines[i]); i++) if (!isSeparator(lines[i])) rows.push(lines[i].trim());
    i--;
    if (rows.length > 1) out.push(rows.join("\n"));
    else if (rows.length && flattenRow(rows[0])) out.push(flattenRow(rows[0]));
  }
  return out;
}

/** A table block's cells, every row as wide as the widest; null for an ordinary line. */
export function tableRows(block: string): string[][] | null {
  const lines = block.split("\n");
  if (lines.length < 2 || !lines.every(isRow)) return null;
  const rows = lines.map(cellsOf);
  const width = Math.max(...rows.map((r) => r.length));
  return rows.map((r) => [...r, ...Array<string>(width - r.length).fill("")]);
}
