import "server-only";
import { audit, checkPolicy, fail, ok, requireDbMode, type ToolContext, type ToolResult } from "./context";
import { structuredFieldsForSection, proposeStructuredFieldValue } from "../pdd/structuredFields";
import { formatDraftBasis, formatSeedAnswersBlock, needsDraft } from "../pdd/draftPlan";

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
  "kind. Instead write each row as its own line: 'Row label: value'. One fact per line, plain text only. " +
  "Output only the section's prose — no heading, no preamble.\n\n" +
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

  const projects = await query<{ name: string; methodology: string; country: string; crediting_start: string | Date | null }>(
    `SELECT name, methodology, country, crediting_start FROM mrv.projects WHERE project_id = $1`,
    [input.projectId],
  );
  if (!projects.length) return fail("draftPddChapterContent: no such project.");
  const project = projects[0];

  const farms = await query<{ name: string; operator: string | null; country: string | null; region: string | null }>(
    `SELECT name, operator, country, region FROM mrv.farms WHERE project_id = $1 AND NOT is_demo AND NOT exclude_from_pdd ORDER BY name`,
    [input.projectId],
  );
  // Farms kept out of this project's PDD (a demo farm, say). The previous draft is fed back in as direction, so a farm
  // already named in it would otherwise survive every redraft — name the exclusion explicitly.
  const excludedFarms = await query<{ name: string }>(
    `SELECT name FROM mrv.farms WHERE project_id = $1 AND (is_demo OR exclude_from_pdd) ORDER BY name`,
    [input.projectId],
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
  const orgProfiles = await query<{
    legal_name: string;
    address: string;
    tax_id: string | null;
    contact_name: string;
    contact_title: string;
    contact_email: string;
    contact_phone: string;
  }>(`SELECT legal_name, address, tax_id, contact_name, contact_title, contact_email, contact_phone FROM mrv.org_profile LIMIT 1`);
  const orgProfileFacts = orgProfiles.length
    ? `\n\nProject Proponent (org profile, real and confirmed — never treat as missing):\n` +
      `Organization name: ${orgProfiles[0].legal_name}\n` +
      `Address: ${orgProfiles[0].address}\n` +
      (orgProfiles[0].tax_id ? `Tax ID: ${orgProfiles[0].tax_id}\n` : "") +
      `Contact person: ${orgProfiles[0].contact_name}, ${orgProfiles[0].contact_title}\n` +
      `Email: ${orgProfiles[0].contact_email}\n` +
      `Telephone: ${orgProfiles[0].contact_phone}`
    : "";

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
    `${project.methodology ?? "VM0042"} corrections and clarifications requirements for: ${input.chapterTitles.join(", ")}`,
    5,
  );

  const projectFacts =
    `Project: ${project.name} · ${project.methodology} · ${project.country}\n` +
    `Participating farms:\n${farmFacts}` +
    excludedFarmsNote +
    orgProfileFacts;

  // The founder's SEED questionnaire answers. Until 2026-11-30 these only gated the Generator and never
  // reached a section's prompt, so updating an answer changed nothing in the PDD.
  const { listSeedAnswers } = await import("../pdd/seedAnswers");
  const seedBlock = formatSeedAnswersBlock((await listSeedAnswers(query, input.projectId)).rows);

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
      if (row.sectionLevel === 1) continue; // the chapter header itself carries no content requirement
      if (input.onlySectionIndices && !input.onlySectionIndices.includes(row.sectionIndex)) continue; // targeted redraft

      // 0082 — a section's structured (table-cell/checkbox) fields are
      // independent of its prose status: propose whatever Rebeka can
      // honestly ground in real, already-known project data, regardless
      // of whether the prose below is answered/skipped/drafted. Today
      // that's exactly one field (the crediting period's own start date,
      // already recorded on mrv.projects) — never a guess at facts only
      // a person knows (whether this project was ever registered with
      // another GHG program).
      const fieldDefs = structuredFieldsForSection(row.sectionIndex);
      if (fieldDefs.length && project.crediting_start) {
        try {
          const startField = fieldDefs.find((f) => f.key === "initial_crediting_start");
          if (startField) {
            const d = project.crediting_start instanceof Date ? project.crediting_start : new Date(`${String(project.crediting_start).slice(0, 10)}T00:00:00Z`);
            const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
            const display = `${String(d.getUTCDate()).padStart(2, "0")}-${MONTHS[d.getUTCMonth()]}-${d.getUTCFullYear()}`;
            await proposeStructuredFieldValue(query, {
              statusId: row.statusId,
              fieldKey: startField.key,
              fieldValue: display,
              proposedBy: ctx.actor,
            });
          }
        } catch {
          // Best-effort — never blocks this section's own prose drafting below.
        }
      }

      if (maxSections !== undefined && draftedThisCall >= maxSections) break outer;
      if (input.timeBudgetMs !== undefined && Date.now() - startedAt >= input.timeBudgetMs) break outer;

      if (row.status === "answered") {
        sections.push({ sectionIndex: row.sectionIndex, sectionTitle: row.sectionTitle, outcome: "kept_answered" });
        continue;
      }
      if (row.status === "skipped") {
        sections.push({ sectionIndex: row.sectionIndex, sectionTitle: row.sectionTitle, outcome: "kept_skipped" });
        continue;
      }

      const guidance = structure[row.sectionIndex]?.body?.trim();
      if (!guidance) {
        sections.push({ sectionIndex: row.sectionIndex, sectionTitle: row.sectionTitle, outcome: "no_guidance" });
        continue;
      }

      if (!needsDraft(row, true, input.freshSince)) {
        sections.push({ sectionIndex: row.sectionIndex, sectionTitle: row.sectionTitle, outcome: "kept_current" });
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

      // Nitzan's own reviewComment on the CURRENT drafted_text (PDD
      // Development interface, 0067) — until now this was recorded but
      // never actually reached a redraft's prompt, so a redraft reworded
      // the section with no idea what was wrong. This is the single
      // strongest, most specific signal available for this exact section.
      const reviewBlock = row.reviewComment?.trim()
        ? `\n\nThe founder reviewed the previous draft and left this note — address it specifically, don't just reword:\n${row.reviewComment.trim()}`
        : "";
      // Section-specific recall: the chapter-wide block above is the fallback; what bears on THIS section is what matters.
      const sectionReference =
        (await recallReference(`${project.methodology ?? "VM0042"} rules, corrections and clarifications for the PDD section "${row.sectionTitle}"`, 4)) ||
        referenceBlock;
      const userMessage =
        `Section: "${row.sectionTitle}"\n` +
        `Verra's own guidance for this section:\n${guidance}\n\n` +
        `Project facts:\n${projectFacts}` +
        formatDraftBasis(row.inputText, row.draftedText) +
        seedBlock +
        reviewBlock +
        excerptBlock +
        lessonsBlock +
        sectionReference;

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
        // Clearing review_comment once it's actually been addressed —
        // otherwise it keeps re-injecting into every future redraft of
        // this section indefinitely, not just the one that resolves it.
        // New text is never approved text: an approval covered the version
        // being replaced.
        await query(
          reviewBlock
            ? `UPDATE mrv.pdd_section_status SET drafted_text = $1, status = 'drafted', updated_by = $2, review_comment = NULL, dev_approved = false WHERE status_id = $3`
            : `UPDATE mrv.pdd_section_status SET drafted_text = $1, status = 'drafted', updated_by = $2, dev_approved = false WHERE status_id = $3`,
          [text, ctx.actor, row.statusId],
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
