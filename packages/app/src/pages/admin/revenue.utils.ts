import { formatDateUtcISO } from '@shared/lib/date-utils';

/** Range presets: months back from today (0 = all history). */
export const REVENUE_PRESETS = [3, 6, 12, 0] as const;
export type RevenuePreset = (typeof REVENUE_PRESETS)[number];

/** First day the "All" preset asks for (before Budgero Cloud sold anything). */
export const REVENUE_ALL_FROM = '2025-09-01';

/** YYYY-MM-DD → Date at UTC midnight, built from parts (no string parsing). */
export function utcDate(ymd: string): Date {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, (m || 1) - 1, d || 1));
}

/** from/to (YYYY-MM-DD, UTC) for a preset, ending today. */
export function presetRange(
  preset: RevenuePreset,
  today: Date = new Date()
): { from: string; to: string } {
  const to = formatDateUtcISO(today);
  if (preset === 0) return { from: REVENUE_ALL_FROM, to };
  const from = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - preset + 1, 1));
  return { from: formatDateUtcISO(from), to };
}

/** Short axis label for a bucket start. */
export function bucketLabel(start: string, granularity: string, locale: string): string {
  const d = utcDate(start);
  const opts: Intl.DateTimeFormatOptions =
    granularity === 'month'
      ? { month: 'short', year: '2-digit', timeZone: 'UTC' }
      : { month: 'short', day: 'numeric', timeZone: 'UTC' };
  return new Intl.DateTimeFormat(locale, opts).format(d);
}

/** USD from cents; whole dollars unless decimals are asked for. */
export function formatUsd(cents: number, locale: string, decimals = 0): string {
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(cents / 100);
}

/** Percent change from prev to cur; null when there's nothing to compare. */
export function percentChange(cur: number, prev: number | null | undefined): number | null {
  if (prev === null || prev === undefined) return null;
  if (prev === 0) return cur === 0 ? 0 : null;
  return (100 * (cur - prev)) / prev;
}

export function ratePct(part: number, whole: number): number {
  return whole > 0 ? Math.round((1000 * part) / whole) / 10 : 0;
}
