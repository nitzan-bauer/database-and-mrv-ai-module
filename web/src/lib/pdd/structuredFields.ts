import "server-only";
import type { SavedValue } from "./formModel";

/**
 * Storage of the PDD's table and checkbox values (mrv.pdd_section_structured_fields, 0082): one row per field per
 * section. Which fields exist is the template's own business — see formSpec.ts.
 */

export type QueryFn = <T extends Record<string, unknown> = Record<string, unknown>>(
  sql: string,
  params?: unknown[],
) => Promise<T[]>;

/** Every saved value of one project, keyed by field id. */
export async function listFormValues(query: QueryFn, projectId: string): Promise<Map<string, SavedValue>> {
  const rows = await query<{ field_key: string; field_value: string | null; updated_by: string; updated_at: string | Date }>(
    `SELECT f.field_key, f.field_value, f.updated_by, f.updated_at
       FROM mrv.pdd_section_structured_fields f
       JOIN mrv.pdd_section_status s ON s.status_id = f.status_id
      WHERE s.project_id = $1`,
    [projectId],
  );
  return new Map(rows.map((r) => [r.field_key, { value: r.field_value, by: r.updated_by, at: r.updated_at }]));
}

/** A person's own value: always written, and Rebeka leaves it alone from then on. */
export async function saveStructuredFieldValue(
  query: QueryFn,
  input: { statusId: string; fieldKey: string; fieldValue: string | null; updatedBy: string },
): Promise<void> {
  await query(
    `INSERT INTO mrv.pdd_section_structured_fields (status_id, field_key, field_value, updated_by)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (status_id, field_key) DO UPDATE SET
       field_value = excluded.field_value,
       updated_by = excluded.updated_by,
       updated_at = clock_timestamp()`,
    [input.statusId, input.fieldKey, input.fieldValue, input.updatedBy],
  );
}

/** Rebeka's value: never replaces one a person saved, and finding nothing to write never empties a filled cell. */
export async function saveAgentFieldValue(
  query: QueryFn,
  input: { statusId: string; fieldKey: string; fieldValue: string | null; agent: string },
): Promise<void> {
  await query(
    `INSERT INTO mrv.pdd_section_structured_fields (status_id, field_key, field_value, updated_by)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (status_id, field_key) DO UPDATE SET
       field_value = coalesce(excluded.field_value, mrv.pdd_section_structured_fields.field_value),
       updated_at = clock_timestamp()
     WHERE mrv.pdd_section_structured_fields.updated_by = $4`,
    [input.statusId, input.fieldKey, input.fieldValue, input.agent],
  );
}
