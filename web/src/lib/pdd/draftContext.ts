import "server-only";
import { formatSeedAnswersBlock } from "./draftPlan";
import { listSeedAnswers } from "./seedAnswers";
import type { QueryFn } from "./structuredFields";

/**
 * What Rebeka knows about the project in every PDD prompt — the prose drafter's and the table filler's alike, so
 * the two never work from different facts.
 */
export async function loadDraftContext(
  query: QueryFn,
  projectId: string,
): Promise<{ projectName: string; methodology: string | null; projectFacts: string; seedBlock: string } | null> {
  const [project] = await query<{ name: string; methodology: string; country: string }>(
    `SELECT name, methodology, country FROM mrv.projects WHERE project_id = $1`,
    [projectId],
  );
  if (!project) return null;

  const farms = await query<{ name: string; operator: string | null; country: string | null; region: string | null }>(
    `SELECT name, operator, country, region FROM mrv.farms WHERE project_id = $1 AND NOT is_demo AND NOT exclude_from_pdd ORDER BY name`,
    [projectId],
  );
  // Farms kept out of this project's PDD (a demo farm, say). The previous draft is fed back in as direction, so a farm
  // already named in it would otherwise survive every redraft — name the exclusion explicitly.
  const excludedFarms = await query<{ name: string }>(
    `SELECT name FROM mrv.farms WHERE project_id = $1 AND (is_demo OR exclude_from_pdd) ORDER BY name`,
    [projectId],
  );
  const excludedFarmsNote = excludedFarms.length
    ? `\n\nNOT part of this project — never mention these farms, even if the direction or the previous draft below names them (leave them out; do not replace them with another farm): ${excludedFarms.map((f) => f.name).join("; ")}.`
    : "";
  const farmFacts = farms.length
    ? farms.map((f) => `- ${f.name} (${[f.region, f.country].filter(Boolean).join(", ")}), farmer: ${f.operator ?? "unknown"}`).join("\n")
    : "No farms recorded yet.";

  // Set once at the org level (0060), not re-typed per project — Nitzan's
  // own instruction after supplying the real letterhead: this is the last
  // time any project's drafting should need to ask for it.
  const [org] = await query<{
    legal_name: string;
    address: string;
    tax_id: string | null;
    contact_name: string;
    contact_title: string;
    contact_email: string;
    contact_phone: string;
  }>(`SELECT legal_name, address, tax_id, contact_name, contact_title, contact_email, contact_phone FROM mrv.org_profile LIMIT 1`);
  const orgProfileFacts = org
    ? `\n\nProject Proponent (org profile, real and confirmed — never treat as missing):\n` +
      `Organization name: ${org.legal_name}\n` +
      `Address: ${org.address}\n` +
      (org.tax_id ? `Tax ID: ${org.tax_id}\n` : "") +
      `Contact person: ${org.contact_name}, ${org.contact_title}\n` +
      `Email: ${org.contact_email}\n` +
      `Telephone: ${org.contact_phone}`
    : "";

  // The founder's SEED questionnaire answers. Until 2026-11-30 these only gated the Generator and never
  // reached a section's prompt, so updating an answer changed nothing in the PDD.
  const seedBlock = formatSeedAnswersBlock((await listSeedAnswers(query, projectId)).rows);

  return {
    projectName: project.name,
    methodology: project.methodology,
    projectFacts:
      `Project: ${project.name} · ${project.methodology} · ${project.country}\n` +
      `Participating farms:\n${farmFacts}` +
      excludedFarmsNote +
      orgProfileFacts,
    seedBlock,
  };
}

/** When the founder last changed a questionnaire answer — anything written before it is out of date. */
export async function latestSeedAnswerAt(query: QueryFn, projectId: string): Promise<Date | null> {
  const [row] = await query<{ at: string | Date | null }>(
    `SELECT max(updated_at) AS at FROM mrv.pdd_seed_answers WHERE project_id = $1`,
    [projectId],
  );
  return row?.at ? new Date(row.at) : null;
}
