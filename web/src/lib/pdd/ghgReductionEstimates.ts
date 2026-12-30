import "server-only";
import { buildVintagePeriods, formatDdMmmYyyy, proRata } from "./vintages";

export interface GhgReductionRow {
  startDisplay: string;
  endDisplay: string;
  /** After the buffer pool allocation. */
  totalTco2e: number;
  /** The buffer pool allocation; null when it is not estimated. */
  bufferTco2e: number | null;
  /** true when this year's figure continues the founder's last given rate rather than being one they typed in. */
  extrapolated: boolean;
  /** How the figure was reached, for the note under the table. */
  basis: string | null;
}

/**
 * Builds the real, current-crediting-period rows for the GHG reductions
 * table from mrv.ghg_reduction_estimates — the founder's own draft
 * figures, one per vintage year, nothing invented on top. A year with no
 * row of its own yet continues at the rate of the most recent year the
 * founder actually gave (Nitzan's own explicit instruction — not this
 * build's guess), and that continuation is written back with
 * source='extrapolated' so it's visible and re-derivable, never confused
 * with a year he actually typed in. ON CONFLICT ... WHERE guards against
 * ever overwriting a human_provided row with an extrapolated one.
 *
 * A stored figure is always a full year (0133); the partial first and last
 * vintages take their share by days, so the rows follow the project's
 * crediting dates.
 */
export async function getGhgReductionRows(
  query: <T extends Record<string, unknown> = Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<T[]>,
  projectId: string,
  creditingStart: Date,
  creditingEnd: Date,
): Promise<GhgReductionRow[]> {
  const periods = buildVintagePeriods(creditingStart, creditingEnd);
  if (!periods.length) return [];

  const existing = await query<{ vintage_year: number; total_net_reductions_tco2e: string; source: string; basis: string | null; buffer_allocation_tco2e: string | null }>(
    `SELECT vintage_year, total_net_reductions_tco2e, source, basis, buffer_allocation_tco2e FROM mrv.ghg_reduction_estimates WHERE project_id = $1`,
    [projectId],
  );
  const byYear = new Map(existing.map((r) => [r.vintage_year, { total: Number(r.total_net_reductions_tco2e), source: r.source, basis: r.basis, buffer: r.buffer_allocation_tco2e === null ? null : Number(r.buffer_allocation_tco2e) }]));

  const humanRows = existing.filter((r) => r.source === "human_provided");
  const lastHumanYear = humanRows.length ? Math.max(...humanRows.map((r) => r.vintage_year)) : null;
  const lastHuman = lastHumanYear !== null ? byYear.get(lastHumanYear)! : null;

  const rows: GhgReductionRow[] = [];
  for (const period of periods) {
    const labelYear = period.start.getUTCFullYear();
    const known = byYear.get(labelYear);

    let total: number;
    let extrapolated: boolean;
    if (known) {
      total = known.total;
      extrapolated = known.source === "extrapolated";
    } else if (lastHuman) {
      total = lastHuman.total;
      extrapolated = true;
      await query(
        `INSERT INTO mrv.ghg_reduction_estimates (project_id, vintage_year, total_net_reductions_tco2e, source, extrapolation_rule, basis, buffer_allocation_tco2e)
         VALUES ($1, $2, $3, 'extrapolated', 'repeat_last_human_provided_rate', $4, $5)
         ON CONFLICT (project_id, vintage_year) DO UPDATE SET
           total_net_reductions_tco2e = excluded.total_net_reductions_tco2e,
           extrapolation_rule = excluded.extrapolation_rule,
           basis = excluded.basis,
           buffer_allocation_tco2e = excluded.buffer_allocation_tco2e,
           updated_at = clock_timestamp()
         WHERE mrv.ghg_reduction_estimates.source = 'extrapolated'`,
        [projectId, labelYear, total, lastHuman.basis, lastHuman.buffer],
      );
    } else {
      continue; // no founder-given figure exists at all yet — nothing honest to show for this year
    }

    const { basis, buffer } = (known ?? lastHuman)!;
    rows.push({
      startDisplay: formatDdMmmYyyy(period.start),
      endDisplay: formatDdMmmYyyy(period.end),
      totalTco2e: proRata(total, period),
      extrapolated,
      basis,
      bufferTco2e: buffer === null ? null : proRata(buffer, period),
    });
  }
  return rows;
}
