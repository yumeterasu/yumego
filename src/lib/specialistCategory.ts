// Pure (client-safe) helpers for 専門コーチ categories -- kept out of
// sheets.ts so the client page can import them without bundling googleapis.

/**
 * Whether a category appears in a given "YYYY-MM" month.
 * - months [] = regular (毎月), otherwise only the listed months (スポット).
 * - endedFrom "YYYY-MM" = soft-deleted from that month onward; earlier
 *   months keep showing it with all of their recorded data.
 */
export function isCategoryActiveInMonth(
  c: { months: string[]; endedFrom: string },
  yearMonth: string
): boolean {
  if (c.months.length > 0 && !c.months.includes(yearMonth)) return false;
  if (c.endedFrom && yearMonth >= c.endedFrom) return false;
  return true;
}
