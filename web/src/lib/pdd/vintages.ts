/**
 * Calendar vintages of a crediting period, and what one full year's estimate gives in each. Pure, so it is testable.
 */
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAY_MS = 86_400_000;

export function formatDdMmmYyyy(d: Date): string {
  return `${String(d.getUTCDate()).padStart(2, "0")}-${MONTHS[d.getUTCMonth()]}-${d.getUTCFullYear()}`;
}

/**
 * One row per calendar year the crediting period actually spans — the first and last rows are partial years
 * (matching Verra's own template example), every year in between is a full Jan 1 – Dec 31 span. Dates are UTC
 * midnights and both ends are inclusive.
 */
export function buildVintagePeriods(creditingStart: Date, creditingEnd: Date): { start: Date; end: Date }[] {
  const periods: { start: Date; end: Date }[] = [];
  let cursor = creditingStart.getTime();
  while (cursor <= creditingEnd.getTime()) {
    const yearEnd = Date.UTC(new Date(cursor).getUTCFullYear(), 11, 31);
    const end = Math.min(yearEnd, creditingEnd.getTime());
    periods.push({ start: new Date(cursor), end: new Date(end) });
    cursor = end + DAY_MS;
  }
  return periods;
}

/** A full-year estimate for one vintage period: a partial year gets its share by days. */
export function proRata(fullYear: number, period: { start: Date; end: Date }): number {
  const year = period.start.getUTCFullYear();
  const daysInYear = (Date.UTC(year + 1, 0, 1) - Date.UTC(year, 0, 1)) / DAY_MS;
  const days = (period.end.getTime() - period.start.getTime()) / DAY_MS + 1;
  return (fullYear * days) / daysInYear;
}
