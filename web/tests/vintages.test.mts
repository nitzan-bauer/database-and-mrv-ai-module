import { test } from "node:test";
import assert from "node:assert/strict";
import { buildVintagePeriods, formatDdMmmYyyy, proRata } from "../src/lib/pdd/vintages.ts";

const day = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d));
const table = (start: Date, end: Date, fullYear: number) =>
  buildVintagePeriods(start, end).map((p) => [formatDdMmmYyyy(p.start), formatDdMmmYyyy(p.end), Math.round(proRata(fullYear, p))]);

test("a 20-year period from 7 July has 21 vintages that add up to 20 full years", () => {
  const rows = table(day(2026, 7, 7), day(2046, 7, 6), 5187);
  assert.equal(rows.length, 21);
  assert.deepEqual(rows[0], ["07-Jul-2026", "31-Dec-2026", 2530]);
  assert.deepEqual(rows[1], ["01-Jan-2027", "31-Dec-2027", 5187]);
  assert.deepEqual(rows[2], ["01-Jan-2028", "31-Dec-2028", 5187]); // a leap year is still one full year
  assert.deepEqual(rows[20], ["01-Jan-2046", "06-Jul-2046", 2657]);
  assert.equal(rows.reduce((sum, r) => sum + (r[2] as number), 0), 103_740);
});

test("the vintages follow the crediting dates", () => {
  const rows = table(day(2026, 11, 11), day(2046, 11, 10), 5187);
  assert.deepEqual(rows[0], ["11-Nov-2026", "31-Dec-2026", 725]);
  assert.deepEqual(rows[20], ["01-Jan-2046", "10-Nov-2046", 4462]);
});

test("a period ending on 1 January keeps its last day", () => {
  assert.deepEqual(table(day(2027, 1, 1), day(2028, 1, 1), 366).map((r) => r[2]), [366, 1]);
});
