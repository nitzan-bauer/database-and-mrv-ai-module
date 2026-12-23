/**
 * How far the PDD is, as shown by the readiness clock and the chapter bars: the sections the founder approved
 * in PDD Development, out of the sections that screen shows a card for. `status` says where a section's text came
 * from (an approved draft stays 'drafted'), so it cannot tell what is approved. Kept free of server imports so it
 * is testable.
 */
export interface ReadinessRow {
  sectionIndex: number;
  sectionTitle: string;
  sectionLevel: number;
  status: "pending" | "answered" | "skipped" | "drafted";
  devApproved: boolean;
}

export interface Readiness {
  total: number;
  approved: number;
  /** Has a draft by Rebeka that is not approved yet. */
  drafted: number;
  approvedPct: number;
}

/** A section with its own card: everything under a chapter, and a chapter heading only if it has tables of its own. */
export function hasSectionCard(
  row: Pick<ReadinessRow, "sectionIndex" | "sectionLevel">,
  fieldsBySection: Record<number, unknown>,
): boolean {
  return row.sectionLevel > 1 || Boolean(fieldsBySection[row.sectionIndex]);
}

function rollUp(rows: ReadinessRow[]): Readiness {
  const total = rows.length;
  const approved = rows.filter((r) => r.devApproved).length;
  const drafted = rows.filter((r) => r.status === "drafted" && !r.devApproved).length;
  return { total, approved, drafted, approvedPct: total ? Math.round((approved / total) * 100) : 0 };
}

/** The whole PDD and each chapter, from rows in document order. A chapter with no cards is left out. */
export function approvalReadiness(
  rows: ReadinessRow[],
  fieldsBySection: Record<number, unknown>,
): { overall: Readiness; chapters: Array<Readiness & { chapterTitle: string }> } {
  const chapters: Array<{ title: string; rows: ReadinessRow[] }> = [];
  for (const r of rows) {
    if (r.sectionLevel === 1 || !chapters.length) chapters.push({ title: r.sectionTitle, rows: [] });
    if (hasSectionCard(r, fieldsBySection)) chapters[chapters.length - 1].rows.push(r);
  }
  return {
    overall: rollUp(chapters.flatMap((c) => c.rows)),
    chapters: chapters.filter((c) => c.rows.length).map((c) => ({ chapterTitle: c.title, ...rollUp(c.rows) })),
  };
}
