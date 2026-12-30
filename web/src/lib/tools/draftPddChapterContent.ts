import "server-only";
import { audit, checkPolicy, fail, ok, requireDbMode, type ToolContext, type ToolResult } from "./context";
import { formatDraftBasis, formatFounderBlock, keepAsInstruction, needsDraft } from "../pdd/draftPlan";
import { loadDraftContext } from "../pdd/draftContext";
import { FIELDS_BY_SECTION, loadPddForm } from "../pdd/formData";
import { describeFilledFields } from "../pdd/formModel";

interface TemplateSection {
  level: number;
  title: string;
  body: string;
}

export interface DraftedSectionOutcome {
  sectionIndex: number;
  sectionTitle: string;
  outcome: "drafted" | "kept_answered" | "kept_skipped" | "kept_current" | "no_guidance" | "error";
  detail?: string;
}

export interface ChapterDraftReadiness {
  chapterTitle: string;
  total: number;
  answered: number;
  drafted: number;
  pending: number;
  draftReadinessPct: number;
}

export interface DraftPddChapterContentResult {
  projectId: string;
  chaptersRequested: string[];
  sections: DraftedSectionOutcome[];
  chapterReadiness: ChapterDraftReadiness[];
  followUpQuestions: string | null;
  modelProviderId: string;
  /** Sections still waiting for a draft because the time budget or section cap was reached. */
  remaining: number;
}

const DRAFTING_SYSTEM_PROMPT =
  "You are Rebeka, CarboNature's Validation Manager AI agent, drafting one section of a real VCS Project " +
  "Description (VM0042, grouped project) that will eventually go to Verra. Write in the professional, " +
  "concise, declarative register real registered VM0042 PDDs use — the kind of writing shown in the " +
  "precedent excerpts you're given, not marketing language. 80-200 words unless the section clearly needs " +
  "more. Ground every factual claim in the direction, project facts, or precedent given to you. If a " +
  "specific fact is needed but not given (a date, a citation, a number), do not invent one — write " +
  "'[NEEDS: <exactly what's missing>]' inline instead of a plausible-sounding placeholder — and never invent " +
  "a number, table row, or figure just to fill a table shape the guidance describes; if you don't have real " +
  "data for a row, write '[NEEDS: <the specific figure>]' for that row instead of a plausible one. " +
  "Verra's own guidance for this section sometimes describes its answer as a table (column headers, rows). " +
  "Never reproduce that as a markdown table — no '|' characters, no '---' separator rows, no markdown of any " +
  "kind. Instead write each row as its own line: 'Row label: value'. One fact per line, plain text only. The one " +
  "exception: a markdown table in the founder's own instructions or text is kept as he gave it, row by row; the " +
  "document prints it as a real table. " +
  "Output only the section's prose — no heading, no preamble.\n\n" +
  "Instructions marked as the founder's HIGHEST AUTHORITY outrank every other source you are given. Follow them " +
  "exactly and never refer to them in the text.\n\n" +
  "When you are told what the section's tables and checkboxes hold, they are filled separately and this overrides " +
  "the two rules above about table rows: write only the prose the section needs around them, never repeat them as " +
  "lines or restate their rows, and write no [NEEDS: ...] for a field shown as still empty (the founder gets that " +
  "list separately). One or two sentences are enough when the tables already cover the section.\n\n" +
  "Quantification approach policy (Nitzan's own direction, 2026-08-19, updated 2026-11-30): at this stage no " +
  "GHG model is run with real data — do not invent model output numbers. But when a section describes how " +
  "emission reductions or removals from a project activity will be quantified, write it around the " +
  "quantification approach defined for this project rather than generically (QA1 = process-based " +
  "biogeochemical model such as DNDC/DayCent; QA2 = measurement-based, stratified sampling, for soil organic " +
  "carbon only; QA3 = default emission factors). The approach the founder defines — in the questionnaire " +
  "answers or the direction for this section — is the one to use. Fertilizer management / synthetic nitrogen " +
  "savings (N2O) is quantified under QA1, QA3 or both, never QA2: use exactly what the founder defined, and " +
  "if nothing is defined write '[NEEDS: quantification approach for fertilizer management]'. Unless the " +
  "founder defined otherwise, mycorrhizae (biofertilizer/soil inoculant) is QA2 and fossil-fuel energy " +
  "savings is QA3. For any other activity, use what the project facts or direction indicate, or write " +
  "'[NEEDS: quantification approach for <activity>]' rather than guessing.";

// Together with the generator's batch budget this stays inside a 60s serverless request.
const SECTION_TIMEOUT_MS = 38_000;

const FOLLOWUP_SYSTEM_PROMPT =
  "You are Rebeka. You just drafted several PDD sections and some remain pending because no direction was " +
  "given for them. Pick exactly 3 of the pending sections whose answers would be short, factual, and quick " +
  "for a non-technical founder to supply from memory — not sections needing research or a technical model " +
  "run. For each: the section title, then exactly 2 short sentences (plain English) telling the person " +
  "precisely what to answer. Number them 1-3. Nothing else.";

/**
 * Turns raw, casual direction (mrv.pdd_section_status.input_text, typed
 * by a person as a pointer, not prose) into actual VM0042-style section
 * text — the gap Nitzan's own PDD Generator brief called out explicitly:
 * up to now the questionnaire was pure passthrough, and his answers were
 * only ever meant as "initial direction", not final wording.
 *
 * Writes to drafted_text, status='drafted' — never input_text, never
 * 'answered'. A model call is not a person standing behind a claim, and
 * conflating the two is exactly the failure mode this build has refused
 * everywhere else (fabricated GHG numbers, invented compliance scores).
 * Section rows already 'answered' by a person are left untouched.
 */
export async function draftPddChapterContent(
  ctx: ToolContext,
  input: {
    projectId: string;
    chapterTitles: string[];
    maxSections?: number;
    onlySectionIndices?: number[];
    /** Stop starting new sections after this long — for callers inside a serverless time limit. */
    timeBudgetMs?: number;
    /** Drafts written after this moment are already current and are not redrafted. */
    freshSince?: Date | null;
  },
): Promise<ToolResult<DraftPddChapterContentResult>> {
  const startedAt = Date.now();
  const guard = requireDbMode("draftPddChapterContent");
  if (guard) return guard;

  const policy = await checkPolicy("draft_pdd_chapter_content", ctx);
  if (!policy.allowed) return fail(policy.reason!, true);

  if (!input.projectId?.trim()) return fail("draftPddChapterContent: projectId is required.");
  if (!input.chapterTitles?.length) return fail("draftPddChapterContent: at least one chapterTitles entry is required.");

  const { query } = await import("../db");
  const { listPddSectionStatus } = await import("../pdd/sectionStatus");
  const { getConfiguredProvider } = await import("../agent/provider");

  const context = await loadDraftContext(query, input.projectId);
  if (!context) return fail("draftPddChapterContent: no such project.");
  const { projectFacts, seedBlock } = context;
  const form = await loadPddForm(query, input.projectId);

  const templates = await query<{ template_id: string; structure: TemplateSection[] }>(
    `SELECT template_id, structure FROM mrv.pdd_templates ORDER BY registered_at DESC LIMIT 1`,
  );
  if (!templates.length) return fail("draftPddChapterContent: no PDD template is registered yet.");
  const structure = templates[0].structure;

  const result = await listPddSectionStatus(query, input.projectId);
  if (!result) return fail("draftPddChapterContent: no PDD template is registered yet.");

  const l1 = result.rows.filter((r) => r.sectionLevel === 1);
  const provider = await getConfiguredProvider();

  // Agent-learning plan (0078): past lessons on this exact action,
  // recalled once per call (not per section — one extra embedding call
  // is cheap, per-section would not be) and folded into every section's
  // own prompt below. This is the one piece of code that turns
  // accumulated feedback/outcomes into an actual influence on what gets
  // written, not just a memory row that sits unread.
  const { recallLessons, recallDomainLessons } = await import("../agent/lessonMemory");
  const pastLessons = await recallLessons(ctx, {
    actionName: "draft_pdd_chapter_content",
    projectId: input.projectId,
    situation: input.chapterTitles.join(", "),
  });
  // Cross-agent (Stage 3): a lesson Dave recorded from a VVB finding, or
  // John from a credit/allocation discrepancy, can surface here too —
  // this is the 'mrv' domain, not scoped to draft_pdd_chapter_content
  // specifically the way recallLessons above is.
  const domainLessons = await recallDomainLessons(ctx, {
    domain: "mrv",
    situation: input.chapterTitles.join(", "),
    projectId: input.projectId,
  });
  const allLessons = [...pastLessons, ...domainLessons];
  const lessonsBlock = allLessons.length
    ? "\n\nLessons from past drafting and related MRV work on this project (apply these — don't repeat a known mistake):\n" +
      allLessons.map((l) => `- ${l.content}`).join("\n")
    : "";

  // Reference library (referenceIngest.ts): the exact wording of the methodology's Corrections & Clarifications and
  // similar documents the agent has studied. Recalled once per call, best-effort — drafting never depends on it.
  const recallReference = async (queryText: string, limit: number): Promise<string> => {
    try {
      const { recallAgentMemory } = await import("./recallAgentMemory");
      const ref = await recallAgentMemory(ctx, { query: queryText, projectId: input.projectId, kind: "protocol", limit });
      if (!ref.ok || !ref.data.memories.length) return "";
      return (
        "\n\nReference material you have studied (the methodology's own Corrections & Clarifications and related rules — " +
        "apply it where it bears on this section, and cite the item, e.g. \"Clarification 6\"; ignore what does not apply):\n" +
        ref.data.memories.map((m) => `- ${m.content.slice(0, 1200)}`).join("\n")
      );
    } catch {
      return "";
    }
  };
  const referenceBlock = await recallReference(
    `${context.methodology ?? "VM0042"} corrections and clarifications requirements for: ${input.chapterTitles.join(", ")}`,
    5,
  );

  // [startIndex, endIndex) per requested chapter — computed once, reused
  // for both the drafting pass below and the follow-up-questions pass.
  const chapterRanges: Array<{ title: string; start: number; end: number }> = [];
  for (const chapterTitle of input.chapterTitles) {
    const chapterIdx = l1.findIndex((r) => r.sectionTitle.trim() === chapterTitle.trim());
    if (chapterIdx === -1) {
      chapterRanges.push({ title: chapterTitle, start: -1, end: -1 });
      continue;
    }
    chapterRanges.push({
      title: chapterTitle,
      start: l1[chapterIdx].sectionIndex,
      end: chapterIdx + 1 < l1.length ? l1[chapterIdx + 1].sectionIndex : Infinity,
    });
  }

  const sections: DraftedSectionOutcome[] = [];
  // Each drafted section costs one sequential LLM call, which on a real
  // template with many pending sections at once can run well past a
  // serverless function's time budget — confirmed live: an unattended
  // scheduled task with no cap ran into Vercel's hard 60s
  // FUNCTION_INVOCATION_TIMEOUT before finishing a single chapter pass.
  // Interactive callers (the PDD Generator, manual drafting from /agents)
  // leave maxSections unset and get the old unlimited behavior — a person
  // watching the request is a different situation than an unattended cron
  // invocation with a hard ceiling. A section this call doesn't reach is
  // simply left 'pending', unchanged, for the next call to pick up.
  const maxSections = input.maxSections;
  let draftedThisCall = 0;
  let attempted = 0;
  const wanted = (row: (typeof result.rows)[number]) =>
    (!input.onlySectionIndices || input.onlySectionIndices.includes(row.sectionIndex)) &&
    needsDraft(row, Boolean(structure[row.sectionIndex]?.body?.trim()), input.freshSince);
  const eligible = result.rows.filter(
    (row) => chapterRanges.some((c) => c.start !== -1 && row.sectionIndex >= c.start && row.sectionIndex < c.end) && wanted(row),
  ).length;

  outer: for (const range of chapterRanges) {
    if (range.start === -1) {
      sections.push({ sectionIndex: -1, sectionTitle: range.title, outcome: "error", detail: "no such chapter in the registered template" });
      continue;
    }
    const chapterRows = result.rows.filter((r) => r.sectionIndex >= range.start && r.sectionIndex < range.end);

    for (const row of chapterRows) {
      if (input.onlySectionIndices && !input.onlySectionIndices.includes(row.sectionIndex)) continue; // targeted redraft

      if (maxSections !== undefined && draftedThisCall >= maxSections) break outer;
      if (input.timeBudgetMs !== undefined && Date.now() - startedAt >= input.timeBudgetMs) break outer;

      const guidance = structure[row.sectionIndex]?.body?.trim() ?? "";
      if (!needsDraft(row, Boolean(guidance), input.freshSince)) {
        // A chapter header carries no content of its own, so it isn't worth reporting.
        if (row.sectionLevel === 1) continue;
        const outcome =
          row.status === "answered" ? "kept_answered" : row.status === "skipped" ? "kept_skipped" : guidance ? "kept_current" : "no_guidance";
        sections.push({ sectionIndex: row.sectionIndex, sectionTitle: row.sectionTitle, outcome });
        continue;
      }
      attempted++;

      let excerptBlock = "";
      try {
        const excerptRows = await query<{ file_name: string; excerpt: string }>(
          `SELECT file_name,
                  ts_headline('english', extracted_text, plainto_tsquery('english', $1),
                    'MaxFragments=2, MaxWords=60, MinWords=20') AS excerpt
             FROM mrv.pdd_precedents
            WHERE tsv @@ plainto_tsquery('english', $1)
            ORDER BY ts_rank_cd(tsv, plainto_tsquery('english', $1)) DESC
            LIMIT 2`,
          [row.sectionTitle],
        );
        if (excerptRows.length) {
          excerptBlock = "\n\nPrecedent excerpts (real, issued VM0042 PDDs — for style/pattern only, not for this project's facts):\n" +
            excerptRows.map((e) => `[${e.file_name}] ${e.excerpt.replace(/<\/?b>/g, "")}`).join("\n");
        }
      } catch {
        // Precedent search is a quality booster, not a dependency — an empty corpus or a query hiccup still lets drafting proceed.
      }

      // The founder's comment (0067) and the ones applied before it (0132) go last and outrank everything else.
      const founderBlock = formatFounderBlock(row.founderInstructions, row.reviewComment);
      // Section-specific recall: the chapter-wide block above is the fallback; what bears on THIS section is what matters.
      const sectionReference =
        (await recallReference(`${context.methodology ?? "VM0042"} rules, corrections and clarifications for the PDD section "${row.sectionTitle}"`, 4)) ||
        referenceBlock;
      const formFields = FIELDS_BY_SECTION[row.sectionIndex];
      const formBlock = formFields
        ? `\n\nThis section's tables and checkboxes (filled separately) currently hold:\n${describeFilledFields(formFields, form.values)}`
        : "";
      const userMessage =
        `Section: "${row.sectionTitle}"\n` +
        `Verra's own guidance for this section:\n${guidance || "(the template gives none - write what the instructions ask for)"}\n\n` +
        `Project facts:\n${projectFacts}` +
        formatDraftBasis(row.inputText, row.draftedText) +
        seedBlock +
        formBlock +
        excerptBlock +
        lessonsBlock +
        sectionReference +
        founderBlock;

      try {
        // With the questionnaire answers in the prompt the default 15s cut sections off, and the model's own
        // thinking used up the default length, ending drafts mid-sentence.
        const resp = await provider.complete({
          system: DRAFTING_SYSTEM_PROMPT,
          userMessage,
          tools: [],
          noThinking: true,
          maxTokens: 4096,
          timeoutMs: SECTION_TIMEOUT_MS,
        });
        const text = resp.kind === "text" ? resp.text.trim() : "";
        if (!text) {
          sections.push({ sectionIndex: row.sectionIndex, sectionTitle: row.sectionTitle, outcome: "error", detail: "empty model response" });
          continue;
        }
        // The version this redraft is about to replace, captured before
        // the UPDATE overwrites it (0079) — only when there was a prior
        // draft; a first-ever draft has nothing to preserve.
        if (row.draftedText?.trim()) {
          await query(
            `INSERT INTO mrv.pdd_section_draft_history (status_id, drafted_text, replaced_by) VALUES ($1, $2, $3)`,
            [row.statusId, row.draftedText, ctx.actor],
          );
        }
        // An applied comment moves to the saved ones, so a later redraft can't undo it. If the founder typed or
        // edited anything while this draft was being written, his text is left as it is for the next run. New text
        // is never approved text: an approval covered the version being replaced.
        await query(
          `UPDATE mrv.pdd_section_status
              SET drafted_text = $1, status = 'drafted', updated_by = $2, dev_approved = false,
                  review_comment = CASE WHEN review_comment IS NOT DISTINCT FROM $5
                                         AND founder_instructions IS NOT DISTINCT FROM $6 THEN NULL ELSE review_comment END,
                  founder_instructions = CASE WHEN review_comment IS NOT DISTINCT FROM $5
                                               AND founder_instructions IS NOT DISTINCT FROM $6 THEN $4 ELSE founder_instructions END
            WHERE status_id = $3`,
          [
            text,
            ctx.actor,
            row.statusId,
            keepAsInstruction(row.founderInstructions, row.reviewComment),
            row.reviewComment,
            row.founderInstructions,
          ],
        );
        sections.push({ sectionIndex: row.sectionIndex, sectionTitle: row.sectionTitle, outcome: "drafted" });
        draftedThisCall++;
      } catch (e) {
        sections.push({ sectionIndex: row.sectionIndex, sectionTitle: row.sectionTitle, outcome: "error", detail: e instanceof Error ? e.message : String(e) });
      }
    }
  }

  // Re-read so the readiness rollup reflects what was just written, not the pre-draft snapshot.
  const { summarizeByChapter } = await import("../pdd/sectionStatus");
  const refreshed = await listPddSectionStatus(query, input.projectId);
  const chapterReadiness: ChapterDraftReadiness[] = (refreshed ? summarizeByChapter(refreshed.rows) : [])
    .filter((c) => input.chapterTitles.includes(c.chapterTitle))
    .map((c) => ({
      chapterTitle: c.chapterTitle,
      total: c.total,
      answered: c.answered,
      drafted: c.drafted,
      pending: c.pending,
      draftReadinessPct: c.total ? Math.round(((c.answered + c.drafted) / c.total) * 100) : 0,
    }));

  const remaining = Math.max(0, eligible - attempted);

  let followUpQuestions: string | null = null;
  const pendingCandidates = (refreshed?.rows ?? []).filter(
    (r) => r.status === "pending" && chapterRanges.some((c) => r.sectionIndex >= c.start && r.sectionIndex < c.end),
  );
  // Not on a partial pass: the sections it did not reach would be listed as "no direction given".
  if (pendingCandidates.length && remaining === 0 && input.timeBudgetMs === undefined) {
    const listText = pendingCandidates
      .map((r) => `- "${r.sectionTitle}": ${structure[r.sectionIndex]?.body?.trim()?.slice(0, 300) || "(no guidance text)"}`)
      .join("\n");
    try {
      const resp = await provider.complete({
        system: FOLLOWUP_SYSTEM_PROMPT,
        userMessage: `Pending sections with no direction yet:\n${listText}`,
        tools: [],
      });
      followUpQuestions = resp.kind === "text" ? resp.text.trim() : null;
    } catch {
      followUpQuestions = null;
    }
  }

  await audit(ctx, "draft_pdd_chapter_content", { type: "project", id: input.projectId }, {
    chaptersRequested: input.chapterTitles,
    draftedCount: sections.filter((s) => s.outcome === "drafted").length,
    errorCount: sections.filter((s) => s.outcome === "error").length,
  });

  // Agent-learning plan (0078): the producer half of the loop this
  // function's own read side (recallLessons, above) consumes on the
  // next call — best-effort, never blocks the real result below.
  const { recordLesson } = await import("../agent/lessonMemory");
  const errors = sections.filter((s) => s.outcome === "error");
  await recordLesson(ctx, {
    agentId: "rebeka",
    actionName: "draft_pdd_chapter_content",
    projectId: input.projectId,
    domain: "mrv",
    outcomeSummary:
      `Drafted ${sections.filter((s) => s.outcome === "drafted").length} section(s) across ${input.chapterTitles.join(", ")}.` +
      (errors.length ? ` Errors: ${errors.map((e) => `"${e.sectionTitle}" — ${e.detail}`).join("; ")}.` : " No errors."),
  });

  return ok({
    projectId: input.projectId,
    chaptersRequested: input.chapterTitles,
    sections,
    chapterReadiness,
    followUpQuestions,
    modelProviderId: provider.id,
    remaining,
  });
}
