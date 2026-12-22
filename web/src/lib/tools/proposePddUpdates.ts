import "server-only";
import { audit, checkPolicy, fail, ok, requireDbMode, type ToolContext, type ToolResult } from "./context";
import { parseProposals } from "../pdd/proposals";

/**
 * What a scheduled scan does with something new it found: it records which PDD sections it would change and why,
 * and changes nothing. The founder approves or rejects each one in PDD Development (decidePddProposal.ts).
 */

export const PDD_DEVELOPMENT_URL = `${process.env.MRV_BASE_URL ?? "https://database-and-mrv-ai-module.vercel.app"}/pdd-development`;

const SYSTEM_PROMPT =
  "You are Rebeka, CarboNature's Validation Manager AI agent. A scan produced new findings. You do NOT edit the " +
  "PDD: you only propose changes, and the founder approves or rejects each one. You are given the PDD's current " +
  "sections and the findings. List a section only when a finding really affects it - it makes the current text " +
  "wrong, outdated or incomplete. General background, marketing claims, what other projects chose and restatements " +
  "of what the text already says are not reasons. Never propose anything that contradicts a section's founder " +
  "instructions, and never repeat a proposal listed as already raised. Proposing nothing is the normal answer. " +
  'Return only a JSON array: [{"id": <section id>, "change": "<one or two sentences: what to add or change>", ' +
  '"evidence": "<the finding and its source URL or name>"}]';

const TEXT_PER_SECTION = 700;
const DEFAULT_MAX = 4;

export interface RaisedProposal {
  sectionLabel: string;
  change: string;
  evidence: string | null;
}

export async function proposePddUpdates(
  ctx: ToolContext,
  input: {
    projectId: string;
    findings: string;
    sourceTask: string;
    onlySectionIndices?: number[];
    maxProposals?: number;
    timeoutMs?: number;
    /** Kept with each proposal and acted on if it is approved. */
    payload?: Record<string, unknown>;
  },
): Promise<ToolResult<{ proposals: RaisedProposal[] }>> {
  const guard = requireDbMode("proposePddUpdates");
  if (guard) return guard;
  const policy = await checkPolicy("draft_pdd_chapter_content", ctx);
  if (!policy.allowed) return fail(policy.reason!, true);
  if (!input.findings.trim()) return ok({ proposals: [] });

  const { query } = await import("../db");
  const { listPddSectionStatus, computeSectionNumbers } = await import("../pdd/sectionStatus");
  const { getConfiguredProvider } = await import("../agent/provider");

  const sections = await listPddSectionStatus(query, input.projectId);
  if (!sections) return fail("proposePddUpdates: no PDD template is registered yet.");
  const numbers = computeSectionNumbers(sections.rows);
  const labelOf = (index: number, title: string) => `${numbers[index]} "${title}"`;

  const current = sections.rows
    .map((r) => ({ ...r, text: (r.status === "drafted" ? r.draftedText : r.status === "answered" ? r.inputText : null)?.trim() ?? "" }))
    .filter((r) => r.text && (!input.onlySectionIndices || input.onlySectionIndices.includes(r.sectionIndex)));
  if (!current.length) return ok({ proposals: [] });

  // Waiting and rejected ones: raising them again would only be noise.
  const raised = await query<{ section_label: string; change_summary: string; status: string }>(
    `SELECT section_label, change_summary, status FROM mrv.pdd_update_proposals
      WHERE project_id = $1 AND status <> 'applied' ORDER BY created_at DESC LIMIT 40`,
    [input.projectId],
  );

  const userMessage =
    "PDD sections:\n" +
    current
      .map(
        (r) =>
          `[id ${r.sectionIndex}] ${labelOf(r.sectionIndex, r.sectionTitle)}\n${r.text.slice(0, TEXT_PER_SECTION)}` +
          (r.founderInstructions ? `\nFounder instructions: ${r.founderInstructions}` : ""),
      )
      .join("\n\n") +
    (raised.length
      ? "\n\nAlready raised:\n" + raised.map((p) => `- (${p.status}) ${p.section_label}: ${p.change_summary}`).join("\n")
      : "") +
    `\n\nNew findings:\n${input.findings.slice(0, 12_000)}`;

  const provider = await getConfiguredProvider();
  let answer: string;
  try {
    const resp = await provider.complete({
      system: SYSTEM_PROMPT,
      userMessage,
      tools: [],
      noThinking: true,
      maxTokens: 2048,
      timeoutMs: input.timeoutMs ?? 45_000,
    });
    answer = resp.kind === "text" ? resp.text : "";
  } catch (e) {
    return fail(`proposePddUpdates: ${e instanceof Error ? e.message : String(e)}`);
  }

  const byIndex = new Map(current.map((r) => [r.sectionIndex, r]));
  const proposals: RaisedProposal[] = [];
  for (const p of parseProposals(answer, new Set(byIndex.keys()), input.maxProposals ?? DEFAULT_MAX)) {
    const row = byIndex.get(p.sectionIndex)!;
    const sectionLabel = labelOf(row.sectionIndex, row.sectionTitle);
    await query(
      `INSERT INTO mrv.pdd_update_proposals
         (project_id, template_id, section_index, section_label, change_summary, evidence, source_task, payload)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)`,
      [input.projectId, sections.templateId, p.sectionIndex, sectionLabel, p.change, p.evidence, input.sourceTask, JSON.stringify(input.payload ?? {})],
    );
    proposals.push({ sectionLabel, change: p.change, evidence: p.evidence });
  }

  await audit(ctx, "propose_pdd_updates", { type: "project", id: input.projectId }, {
    sourceTask: input.sourceTask,
    proposed: proposals.length,
  });
  return ok({ proposals });
}

/** The report's section about the PDD, in words that can't be read as "it was already changed". */
export function proposalParagraphs(result: ToolResult<{ proposals: RaisedProposal[] }>): string[] {
  if (!result.ok) return [`PDD: the findings could not be checked against the PDD (${result.error}). Nothing was changed.`];
  const { proposals } = result.data;
  if (!proposals.length) return ["PDD: nothing was changed, and no update is proposed."];
  return [
    `PDD: nothing was changed. ${proposals.length} update(s) wait for your approval at ${PDD_DEVELOPMENT_URL}`,
    ...proposals.map((p, i) => `${i + 1}. ${p.sectionLabel}: ${p.change}` + (p.evidence ? ` (${p.evidence})` : "")),
  ];
}
