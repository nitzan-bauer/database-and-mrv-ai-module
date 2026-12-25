/**
 * The decisions around the PDD's table and checkbox fields: what system data fills by itself, what is still
 * missing, what Rebeka may (re)fill, and how her answer is read. Pure, so it is testable.
 */
import { parseRows, type FormField } from "./formXml.ts";

/** The author recorded on a value Rebeka wrote. Any other author is a person, whose value she never replaces. */
export const FORM_AGENT = "rebeka";

export interface SavedValue {
  value: string | null;
  by: string;
  at: string | Date;
}

export interface FormFacts {
  methodology: string | null;
  projectStartDisplay: string | null;
  creditingStartDisplay: string | null;
  creditingEndDisplay: string | null;
  org: { legalName: string; address: string; contactName: string; contactTitle: string; contactEmail: string; contactPhone: string } | null;
  ghg: Array<{ startDisplay: string; endDisplay: string; totalTco2e: number }>;
}

const tco2e = (n: number) => Math.round(n).toLocaleString("en-US");

/** Whole years from the first to the last day of the period; a 20-year one has 21 calendar-year vintages. */
function periodYears(start: string | null, end: string | null): number | null {
  const days = (Date.parse(`${end} UTC`) - Date.parse(`${start} UTC`)) / 86_400_000 + 1;
  return days > 0 ? Math.round(days / 365.25) || null : null;
}

/** Values taken straight from data already on file. Rebeka is not asked about these; a person may override them. */
export function autoFormValues(facts: FormFacts): Record<string, string> {
  const out: Record<string, string> = {};
  const set = (id: string, value: string | null | undefined) => {
    if (value?.trim()) out[id] = value;
  };

  if (facts.org) {
    const o = facts.org;
    [o.legalName, o.contactName, o.contactTitle, o.address, o.contactPhone, o.contactEmail].forEach((v, r) => set(`t11.r${r}c1`, v));
  }
  // No other entity is involved unless the founder says so (his default, recorded in the questionnaire).
  set("t12.r0c1", "N/A — no entities other than the Project Proponent");
  for (let r = 1; r <= 7; r++) set(`t12.r${r}c1`, "N/A");

  set("t5.r1c1", facts.creditingStartDisplay);
  set("t13.r0c1", facts.projectStartDisplay);
  set("t14.r0c1", facts.creditingStartDisplay);
  set("t15.r1c1", facts.creditingStartDisplay);
  set("t15.r2c1", facts.creditingEndDisplay);

  if (facts.methodology?.includes("VM0042")) {
    // VM0042 is an agricultural land management methodology: 20-year renewable periods, no capacity limit.
    set("cb-664406677", "20–100 years (specify below)");
    set("cb1681456924", "No");
    set("cb1554036573", "No");
    for (const id of ["cb-749815085", "cb-1970430044", "cb695045998", "cb-2123361572", "cb2145928397"]) set(id, "N/A");
    for (let t = 6; t <= 10; t++) set(`t${t}.r1c0`, "N/A — VM0042 has no capacity limit.");
    set("t56.r0c0", `Methodology, module, or tool ID: ${facts.methodology}`);
    set("t66.r0c1", "Project method (VM0042 v2.2 §7): regulatory surplus, barrier analysis (VT0008 Step 2), and common-practice assessment (VT0008)");
  }

  if (facts.ghg.length) {
    const total = facts.ghg.reduce((sum, r) => sum + r.totalTco2e, 0);
    set("t16", JSON.stringify(facts.ghg.map((r) => [r.startDisplay, r.endDisplay, tco2e(r.totalTco2e)])));
    set("t16.r5c1", tco2e(total));
    const years = periodYears(facts.creditingStartDisplay, facts.creditingEndDisplay);
    if (years) {
      set("t16.r6c1", String(years));
      set("t16.r7c1", tco2e(total / years));
    }
    set(
      "cb-1335066188",
      facts.ghg.some((r) => r.totalTco2e > 300_000) ? ">300 000 tCO2e/year (large project)" : "≤300 000 tCO2e/year (project)",
    );
  }
  return out;
}

/**
 * Rebeka's text without what a removed [NEEDS: …] note leaves behind ("register. ."); with no letter or digit
 * left it is no value at all.
 */
function tidyText(text: string): string | null {
  const tidy = text
    .replace(/[ \t]+([.,;:])/g, "$1")
    .replace(/([.,;:])\.+(?=\s|$)/g, "$1")
    .trim();
  return /[\p{L}\p{N}]/u.test(tidy) ? tidy : null;
}

/** What goes into the document: a saved value wins (a person's blank included), otherwise the system's own. */
export function effectiveValues(
  fields: FormField[],
  saved: Map<string, SavedValue>,
  auto: Record<string, string>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of fields) {
    const s = saved.get(f.id);
    const mine = s && s.by === FORM_AGENT;
    const savedValue = mine && f.kind === "text" && s.value ? tidyText(s.value) : s?.value;
    // Rebeka's empty answer does not blank a value the system knows; a person's does.
    const useSaved = s && (savedValue?.trim() || !mine);
    const value = useSaved ? savedValue : auto[f.id];
    if (value?.trim()) out[f.id] = value;
  }
  return out;
}

export function isEmptyValue(field: FormField, value: string | undefined): boolean {
  return field.kind === "list" ? parseRows(value).length === 0 : !value?.trim();
}

/** The fields of one section that would reach the document empty. */
export function missingFields(fields: FormField[], values: Record<string, string>): FormField[] {
  return fields.filter((f) => isEmptyValue(f, values[f.id]));
}

/**
 * Which of a section's fields Rebeka should fill now: hers to fill, not known from system data, and either never
 * attempted or attempted before something she should react to — a newer questionnaire answer, or a note on the
 * section. A value a person saved is never listed.
 */
export function fieldsNeedingFill(
  fields: FormField[],
  saved: Map<string, SavedValue>,
  auto: Record<string, string>,
  section: { status: string; devApproved: boolean; reviewComment: string | null; updatedAt: string | Date },
  latestAnswerAt: Date | null,
): FormField[] {
  const commented = Boolean(section.reviewComment?.trim());
  if (!commented && (section.devApproved || section.status === "skipped")) return [];
  const time = (v: string | Date) => new Date(v).getTime();
  return fields.filter((f) => {
    if (f.fill !== "ai" || auto[f.id]) return false;
    const s = saved.get(f.id);
    if (!s) return true;
    if (s.by !== FORM_AGENT) return false;
    if (latestAnswerAt && time(s.at) < latestAnswerAt.getTime()) return true;
    return Boolean(section.reviewComment?.trim()) && time(s.at) < time(section.updatedAt);
  });
}

const BLANK = /^(null|none|unknown|tbd|choose an item\.|\[needs[^\]]*\])$/i;

function cleanText(value: unknown): string | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const text = String(value)
    .replace(/\[NEEDS:[^\]]*\]/g, "")
    .replace(/\*\*/g, "")
    .trim();
  return !text || BLANK.test(text) ? null : tidyText(text);
}

function readCell(field: FormField, value: unknown): string | null {
  if (field.kind === "choice") {
    const text = cleanText(value)?.toLowerCase();
    return field.options.find((o) => o.toLowerCase() === text || o.toLowerCase().split(" (")[0] === text) ?? null;
  }
  if (field.kind === "list") {
    if (!Array.isArray(value)) return null;
    const rows = value
      .filter(Array.isArray)
      .map((row) => field.columns.map((_, i) => cleanText((row as unknown[])[i]) ?? ""))
      .filter((row) => row.some(Boolean));
    return rows.length ? JSON.stringify(rows) : null;
  }
  return cleanText(value);
}

/**
 * Rebeka's answer, a JSON object keyed by field id. Every asked field comes back — null where she gave nothing
 * usable — so it is recorded as attempted. Throws when there is no JSON object to read.
 */
export function parseFormAnswer(text: string, asked: FormField[]): Array<{ id: string; value: string | null }> {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end <= start) throw new Error("the model returned no JSON object");
  const answer = JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
  return asked.map((f) => ({ id: f.id, value: readCell(f, answer[f.id]) }));
}

/** One section's tables as plain lines, for the prompt that writes the prose around them. */
export function describeFilledFields(fields: FormField[], values: Record<string, string>): string {
  return fields
    .map((f) => {
      const value = values[f.id];
      if (isEmptyValue(f, value)) return `- ${f.label}: (still empty)`;
      if (f.kind !== "list") return `- ${f.label}: ${value}`;
      const rows = parseRows(value)
        .slice(0, 12)
        .map((row) => row.join(" | "));
      return `- ${f.label}\n  ${rows.join("\n  ")}`;
    })
    .join("\n");
}

const normalizeLabel = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * Earlier drafts wrote table content as "Row label: value" lines under the empty table. Once the table holds the
 * value, that line repeats it, so it is left out of the document. Lines for still-empty fields stay, and so does a
 * line that says something is missing.
 */
export function stripLinesCoveredByTables(text: string, fields: FormField[], values: Record<string, string>): string {
  const covered = new Set<string>();
  for (const f of fields) {
    if (isEmptyValue(f, values[f.id])) continue;
    if (f.kind === "list") for (const c of f.columns) covered.add(normalizeLabel(c.label));
    else covered.add(normalizeLabel(f.label));
  }
  covered.delete("");
  return text
    .split(/\r?\n/)
    .filter((line) => {
      const label = line.match(/^\s*(?:[-•*]\s+)?\*{0,2}([^:*]{2,120}?)\*{0,2}\s*:/)?.[1];
      return !label || !covered.has(normalizeLabel(label)) || line.includes("[NEEDS:");
    })
    .join("\n");
}
