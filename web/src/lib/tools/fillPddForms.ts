import "server-only";
import { audit, checkPolicy, fail, ok, requireDbMode, type ToolContext, type ToolResult } from "./context";
import { latestSeedAnswerAt, loadDraftContext } from "../pdd/draftContext";
import { formatFounderBlock } from "../pdd/draftPlan";
import { FIELDS_BY_SECTION, loadPddForm } from "../pdd/formData";
import { FORM_AGENT, fieldsNeedingFill, parseFormAnswer } from "../pdd/formModel";
import type { FormField } from "../pdd/formXml";
import { computeSectionNumbers, listPddSectionStatus, type PddSectionStatusRow } from "../pdd/sectionStatus";
import { saveAgentFieldValue } from "../pdd/structuredFields";

export interface FillPddFormsResult {
  projectId: string;
  /** Fields she gave a value, and fields still empty because she had no source — in the groups handled by this call. */
  filled: number;
  empty: number;
  groupsDone: number;
  /** Groups of fields still waiting. */
  remaining: number;
  errors: string[];
}

// One call asks for at most this many fields, so its answer fits and ends within the timeout.
const GROUP_SIZE = 20;
const PARALLEL = 3;
const GROUP_TIMEOUT_MS = 38_000;

const FORM_SYSTEM_PROMPT =
  "You are Rebeka, CarboNature's Validation Manager AI agent, filling the table cells and checkbox questions of one " +
  "section of a real VCS Project Description (VM0042) that will go to Verra and a validation body. Answer with one " +
  "JSON object and nothing else: every requested field id as a key.\n" +
  "- A value only when the founder's questionnaire answers, notes, or the project facts support it; otherwise null. " +
  "A null is correct and expected — the founder is shown what is missing.\n" +
  "- Never state that something happened (a consultation, consent, signature, sampling, risk analysis, check, " +
  "publication) unless a source says it happened. Something planned may be described as planned only if a source " +
  "says it is planned.\n" +
  "- Never invent a number, date, name, ID, law or species.\n" +
  "- Clearly not applicable to this project (for example a question the template asks only of another project type, " +
  "or details that apply only after answering Yes to a question the sources answer No): 'N/A — <short reason>'.\n" +
  "- Checkbox questions: exactly one of the listed options, only when the sources settle it, else null.\n" +
  "- Lists: an array of rows, each an array of strings in the column order given, or null.\n" +
  "- Classification that follows from the methodology itself (sectoral scope, project category, activity type) may " +
  "be taken from it. Where options are listed, use one of them verbatim.\n" +
  "- The current draft is your own earlier text, not evidence: use it only where it agrees with the sources.\n" +
  "- Quantification approach: the one the founder defined. Soil organic carbon measurement is QA2; fertilizer / " +
  "nitrogen (N2O) is QA1, QA3 or both, never QA2.\n" +
  "- English, concise and declarative, no markdown. Dates as DD-MMM-YYYY.";

interface Group {
  row: PddSectionStatusRow;
  fields: FormField[];
}

function describeField(f: FormField): string {
  if (f.kind === "choice") return `- ${f.id} (checkbox, options: ${f.options.join(" / ")}): ${f.label}`;
  if (f.kind === "list") {
    const columns = f.columns.map(
      (c) => `${c.label}${c.options ? ` [one of: ${c.options.join(" / ")}]` : c.hint ? ` [${c.hint.slice(0, 200)}]` : ""}`,
    );
    return `- ${f.id} (list, columns in this order): ${columns.join(" ; ")}`;
  }
  const extra = f.options ? ` [one of: ${f.options.join(" / ")}]` : f.hint ? ` — template instruction: ${f.hint}` : "";
  return `- ${f.id}: ${f.label}${extra}`;
}

/**
 * Rebeka fills the PDD's tables and checkboxes from the same sources she drafts from, a group of fields at a time.
 * What a person saved, system data, approved and skipped sections are left alone. Resumable: each group is saved
 * as it comes back, and only fields still needing a value are asked about again.
 */
export async function fillPddForms(
  ctx: ToolContext,
  input: { projectId: string; onlySectionIndices?: number[]; timeBudgetMs?: number },
): Promise<ToolResult<FillPddFormsResult>> {
  const startedAt = Date.now();
  const guard = requireDbMode("fillPddForms");
  if (guard) return guard;
  // The same permission as drafting prose: this is the other half of the same section.
  const policy = await checkPolicy("draft_pdd_chapter_content", ctx);
  if (!policy.allowed) return fail(policy.reason!, true);

  const { query } = await import("../db");
  const context = await loadDraftContext(query, input.projectId);
  if (!context) return fail("fillPddForms: no such project.");
  const sections = await listPddSectionStatus(query, input.projectId);
  if (!sections) return fail("fillPddForms: no PDD template is registered yet.");
  const form = await loadPddForm(query, input.projectId);
  const latestAnswerAt = await latestSeedAnswerAt(query, input.projectId);
  const numbers = computeSectionNumbers(sections.rows);

  const groups: Group[] = [];
  for (const row of sections.rows) {
    if (input.onlySectionIndices && !input.onlySectionIndices.includes(row.sectionIndex)) continue;
    const needed = fieldsNeedingFill(
      FIELDS_BY_SECTION[row.sectionIndex] ?? [],
      form.saved,
      form.auto,
      row,
      latestAnswerAt,
    );
    for (let i = 0; i < needed.length; i += GROUP_SIZE) groups.push({ row, fields: needed.slice(i, i + GROUP_SIZE) });
  }

  const { getConfiguredProvider } = await import("../agent/provider");
  const provider = await getConfiguredProvider();
  let filled = 0;
  let empty = 0;
  let groupsDone = 0;
  const errors: string[] = [];

  const fillGroup = async ({ row, fields }: Group) => {
    const userMessage =
      `Section ${numbers[row.sectionIndex]} "${row.sectionTitle}"\n` +
      `Verra's guidance for this section:\n${(row.guidance ?? "").slice(0, 4000)}\n\n` +
      `Fields to fill:\n${fields.map(describeField).join("\n")}\n\n` +
      `Project facts:\n${context.projectFacts}` +
      context.seedBlock +
      (row.inputText?.trim() ? `\n\nFrom the founder for this section:\n${row.inputText.trim()}` : "") +
      (row.draftedText?.trim() ? `\n\nCurrent draft of this section:\n${row.draftedText.trim()}` : "") +
      formatFounderBlock(row.founderInstructions, row.reviewComment);
    try {
      const resp = await provider.complete({
        system: FORM_SYSTEM_PROMPT,
        userMessage,
        tools: [],
        noThinking: true,
        maxTokens: 4096,
        timeoutMs: GROUP_TIMEOUT_MS,
      });
      const answers = parseFormAnswer(resp.kind === "text" ? resp.text : "", fields);
      for (const a of answers) {
        await saveAgentFieldValue(query, { statusId: row.statusId, fieldKey: a.id, fieldValue: a.value, agent: FORM_AGENT });
        if (a.value) filled++;
        else if (!form.saved.get(a.id)?.value?.trim()) empty++;
      }
      groupsDone++;
    } catch (e) {
      errors.push(`${numbers[row.sectionIndex]} "${row.sectionTitle}": ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  let next = 0;
  while (next < groups.length) {
    if (input.timeBudgetMs !== undefined && Date.now() - startedAt >= input.timeBudgetMs) break;
    const batch = groups.slice(next, next + PARALLEL);
    next += batch.length;
    await Promise.all(batch.map(fillGroup));
  }

  await audit(ctx, "draft_pdd_chapter_content", { type: "project", id: input.projectId }, {
    forms: true,
    filled,
    empty,
    errorCount: errors.length,
  });

  return ok({ projectId: input.projectId, filled, empty, groupsDone, remaining: groups.length - groupsDone, errors });
}
