/**
 * The pure half of "scans propose, the founder decides" (0132): reading the model's list of proposed PDD changes
 * and turning an approved one into an instruction. Free of server imports so it is testable.
 */
export interface ProposedChange {
  sectionIndex: number;
  change: string;
  evidence: string | null;
}

const clean = (v: unknown): string => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "");

/** Only sections that were offered, one proposal each, at most `max`. Anything unreadable is no proposal. */
export function parseProposals(text: string, offered: ReadonlySet<number>, max: number): ProposedChange[] {
  const start = text.indexOf("[");
  const end = text.lastIndexOf("]");
  if (start < 0 || end <= start) return [];
  let items: unknown;
  try {
    items = JSON.parse(text.slice(start, end + 1));
  } catch {
    return [];
  }
  if (!Array.isArray(items)) return [];
  const seen = new Set<number>();
  const out: ProposedChange[] = [];
  for (const item of items as Array<Record<string, unknown> | null>) {
    const sectionIndex = Number(item?.id);
    const change = clean(item?.change);
    if (!change || !offered.has(sectionIndex) || seen.has(sectionIndex)) continue;
    seen.add(sectionIndex);
    out.push({ sectionIndex, change, evidence: clean(item?.evidence) || null });
    if (out.length === max) break;
  }
  return out;
}

/** The comment an approved proposal leaves on its section, on one line so it is kept as one instruction. */
export function approvalComment(change: string, evidence: string | null, pending: string | null): string {
  const approved = `Approved update: ${clean(change)}` + (clean(evidence) ? ` (source: ${clean(evidence)})` : "");
  const before = pending?.trim();
  return before ? `${before}\n${approved}` : approved;
}
