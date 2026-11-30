import "server-only";
import GENERATED_FIELDS from "./formFields.generated.json";
import type { FormField } from "./formXml";
import { autoFormValues, effectiveValues, type FormFacts, type SavedValue } from "./formModel";
import { listFormValues, type QueryFn } from "./structuredFields";
import { getGhgReductionRows } from "./ghgReductionEstimates";

export const FORM_FIELDS = GENERATED_FIELDS as FormField[];

export const FIELDS_BY_SECTION: Record<number, FormField[]> = FORM_FIELDS.reduce(
  (bySection, field) => {
    (bySection[field.sectionIndex] ??= []).push(field);
    return bySection;
  },
  {} as Record<number, FormField[]>,
);

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// node-postgres hands a `date` column back as a Date at local midnight (see syncPddGoogleDoc.ts), or as text.
function parts(value: string | Date): [number, number, number] {
  if (value instanceof Date) return [value.getFullYear(), value.getMonth(), value.getDate()];
  const [y, m, d] = value.slice(0, 10).split("-").map(Number);
  return [y, m - 1, d];
}
const display = (value: string | Date | null) => {
  if (!value) return null;
  const [y, m, d] = parts(value);
  return `${String(d).padStart(2, "0")}-${MONTHS[m]}-${y}`;
};

export interface PddForm {
  saved: Map<string, SavedValue>;
  auto: Record<string, string>;
  /** What the document gets. */
  values: Record<string, string>;
}

/** One project's table and checkbox values: what is saved, what system data supplies, and the result. */
export async function loadPddForm(query: QueryFn, projectId: string): Promise<PddForm> {
  const [project] = await query<{
    methodology: string | null;
    crediting_start: string | Date | null;
    crediting_end: string | Date | null;
    project_start_date: string | Date | null;
  }>(`SELECT methodology, crediting_start, crediting_end, project_start_date FROM mrv.projects WHERE project_id = $1`, [
    projectId,
  ]);
  const [org] = await query<{
    legal_name: string;
    address: string;
    contact_name: string;
    contact_title: string;
    contact_email: string;
    contact_phone: string;
  }>(`SELECT legal_name, address, contact_name, contact_title, contact_email, contact_phone FROM mrv.org_profile LIMIT 1`);

  let ghg: FormFacts["ghg"] = [];
  if (project?.crediting_start && project.crediting_end) {
    const utc = (v: string | Date) => new Date(Date.UTC(...parts(v)));
    ghg = await getGhgReductionRows(query, projectId, utc(project.crediting_start), utc(project.crediting_end));
  }

  const auto = autoFormValues({
    methodology: project?.methodology ?? null,
    projectStartDisplay: display(project?.project_start_date ?? project?.crediting_start ?? null),
    creditingStartDisplay: display(project?.crediting_start ?? null),
    creditingEndDisplay: display(project?.crediting_end ?? null),
    org: org
      ? {
          legalName: org.legal_name,
          address: org.address,
          contactName: org.contact_name,
          contactTitle: org.contact_title,
          contactEmail: org.contact_email,
          contactPhone: org.contact_phone,
        }
      : null,
    ghg,
  });
  const saved = await listFormValues(query, projectId);
  return { saved, auto, values: effectiveValues(FORM_FIELDS, saved, auto) };
}
