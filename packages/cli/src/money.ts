// Budgero stores every amount as an integer number of milliunits: 1 unit of the currency = 1000
// (12.50 EUR = 12500). The headless REST API reads and writes milliunits. The CLI and the MCP tools
// take and show plain decimal amounts and convert at this boundary only.

import { UsageError } from './paths.js';

export const MILLI = 1000;
const MAX_MILLI = Number.MAX_SAFE_INTEGER;
const DECIMAL = /^(\d+)(?:[.,](\d{1,3}))?$/;

/**
 * Parses a user amount (`12`, `12.5`, `12.50`, `12,50`, `0.005`) into milliunits. No sign, no thousands
 * separators, at most 3 decimals. `allowZero` for amounts where 0 means "clear" (an assignment).
 */
export function parseAmount(input: string | number, opts: { allowZero?: boolean } = {}): number {
  let milli: number;
  if (typeof input === 'number') {
    if (!Number.isFinite(input) || input < 0) throw new UsageError(`invalid amount: ${input}`);
    milli = Math.round(input * MILLI);
    if (Math.abs(milli - input * MILLI) > 1e-6 * Math.max(1, Math.abs(input)))
      throw new UsageError(`invalid amount: ${input} (at most 3 decimals)`);
  } else {
    const m = DECIMAL.exec(input.trim());
    if (!m) throw new UsageError(`invalid amount: "${input}" (use digits like 12.50)`);
    const whole = m[1]!.replace(/^0+(?=\d)/, '');
    const frac = (m[2] ?? '').padEnd(3, '0');
    if (whole.length > 12) throw new UsageError(`amount too large: ${input}`);
    milli = Number(whole) * MILLI + Number(frac);
  }
  if (!Number.isSafeInteger(milli) || milli > MAX_MILLI)
    throw new UsageError(`amount too large: ${input}`);
  if (milli === 0 && !opts.allowZero) throw new UsageError('amount must be more than 0');
  return milli;
}

/** Milliunits as a decimal number (12500 → 12.5), for JSON output. */
export const toDecimal = (milli: number | null | undefined): number =>
  milli === null || milli === undefined ? 0 : milli / MILLI;

/** Milliunits as text with 2 decimals (3 when the amount has a third), thousands grouped: -1,234.50 */
export function formatAmount(milli: number | null | undefined): string {
  const v = milli ?? 0;
  const neg = v < 0;
  const abs = Math.abs(v);
  const whole = Math.floor(abs / MILLI);
  const frac = abs % MILLI;
  const fracText =
    frac % 10 === 0 ? String(frac / 10).padStart(2, '0') : String(frac).padStart(3, '0');
  const grouped = String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${neg ? '-' : ''}${grouped}.${fracText}`;
}
