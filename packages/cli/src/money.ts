// Budgero stores every amount as an integer in the currency's storage scale: fiat in milliunits (1 unit of
// the currency = 1000, 12.50 EUR = 12500), crypto at 1e8 per unit (satoshis). The headless REST API reads and
// writes those integers. The CLI and the MCP tools take and show plain decimal amounts and convert at this
// boundary only, once the currency is known.

import { UsageError } from './paths.js';

export const MILLI = 1000;
const CRYPTO_SCALE = 100_000_000;
const MAX = Number.MAX_SAFE_INTEGER;
const DECIMAL = /^(\d+)(?:[.,](\d{1,8}))?$/;

// Mirrors packages/core/src/currencies/index.ts (the CLI ships without core).
const CRYPTO = new Set(
  'BTC ETH USDT USDC BNB XRP SOL ADA DOGE TRX DOT LTC AVAX LINK XLM XMR XNO ATOM UNI BCH ETC FIL NEAR ARB OP DAI'.split(
    ' '
  )
);
const ZERO_DECIMAL = new Set(
  'BIF CLP DJF GNF ISK JPY KMF KRW PYG RWF UGX VND VUV XAF XOF XPF'.split(' ')
);

/** Storage units per whole unit of `currency`. */
export const scaleOf = (currency: string | null | undefined): number =>
  CRYPTO.has(String(currency ?? '').toUpperCase()) ? CRYPTO_SCALE : MILLI;

/**
 * Decimals a user may type for `currency`, as in the app: its amount cells commit 2 decimals for fiat (fewer when
 * the currency has fewer, JPY 0) and 8 for crypto. The headless refuses anything finer with the same rule.
 */
export function decimalsOf(currency: string | null | undefined): number {
  const code = String(currency ?? '').toUpperCase();
  if (CRYPTO.has(code)) return 8;
  return ZERO_DECIMAL.has(code) ? 0 : 2;
}

export function precisionMessage(currency: string | null | undefined): string {
  const code = String(currency || 'This currency').toUpperCase();
  const d = decimalsOf(currency);
  return d === 0
    ? `${code} amounts are whole numbers (no decimals)`
    : `${code} amounts have at most ${d} decimals`;
}

/** A user amount, still in decimal text: `whole` digits and `frac` digits (no sign, at most 8 decimals). */
export interface Decimal {
  whole: string;
  frac: string;
}

/**
 * Parses a user amount (`12`, `12.5`, `12.50`, `12,50`, a JSON number) into a Decimal. No sign, no thousands
 * separators. `allowZero` for amounts where 0 means "clear" (an assignment). The currency check comes later
 * (toUnits), once the account or budget is known.
 */
export function parseDecimal(input: string | number, opts: { allowZero?: boolean } = {}): Decimal {
  let text: string;
  if (typeof input === 'number') {
    if (!Number.isFinite(input) || input < 0) throw new UsageError(`invalid amount: ${input}`);
    // shortest round-trip text, never exponent notation for the amounts people type
    text = input.toLocaleString('en-US', { useGrouping: false, maximumFractionDigits: 10 });
  } else text = input.trim();
  const m = DECIMAL.exec(text);
  if (!m) {
    if (/^\d+[.,]\d{9,}$/.test(text))
      throw new UsageError(`invalid amount: ${input} (too many decimals)`);
    throw new UsageError(`invalid amount: "${input}" (use digits like 12.50)`);
  }
  const whole = m[1]!.replace(/^0+(?=\d)/, '');
  const frac = (m[2] ?? '').replace(/0+$/, '');
  if (whole.length > 15) throw new UsageError(`amount too large: ${input}`);
  if (!opts.allowZero && /^0*$/.test(whole) && frac === '')
    throw new UsageError('amount must be more than 0');
  return { whole, frac };
}

/** A Decimal in `currency`'s storage units; more decimals than the currency allows ⇒ UsageError. */
export function toUnits(d: Decimal, currency: string | null | undefined): number {
  if (d.frac.length > decimalsOf(currency)) throw new UsageError(precisionMessage(currency));
  const scale = scaleOf(currency);
  const digits = String(scale).length - 1;
  const units = Number(d.whole) * scale + Number(d.frac.padEnd(digits, '0') || '0');
  if (!Number.isSafeInteger(units) || units > MAX) throw new UsageError('amount too large');
  return units;
}

export const decimalText = (d: Decimal): string => (d.frac ? `${d.whole}.${d.frac}` : d.whole);

/** Parses into milliunits (fiat, at most 3 decimals): what the CLI used before currencies had their own scale. */
export function parseAmount(input: string | number, opts: { allowZero?: boolean } = {}): number {
  const d = parseDecimal(input, opts);
  if (d.frac.length > 3) throw new UsageError(`invalid amount: ${input} (at most 3 decimals)`);
  return Number(d.whole) * MILLI + Number(d.frac.padEnd(3, '0'));
}

/** Storage units as a decimal number (12500 EUR → 12.5), for JSON output. */
export const toDecimal = (units: number | null | undefined, currency?: string | null): number =>
  units === null || units === undefined ? 0 : units / scaleOf(currency);

/** A decimal number as text: 2 decimals, more when it has them (up to 8), thousands grouped: -1,234.50 */
export function formatDecimal(v: number): string {
  const neg = v < 0;
  const [whole, frac = ''] = Math.abs(v).toFixed(8).replace(/0+$/, '').split('.') as [
    string,
    string?,
  ];
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${neg && (Number(whole) > 0 || /[1-9]/.test(frac)) ? '-' : ''}${grouped}.${frac.padEnd(2, '0')}`;
}

/** Milliunits as text with 2 decimals (3 when the amount has a third), thousands grouped: -1,234.50 */
export const formatAmount = (milli: number | null | undefined): string =>
  formatDecimal((milli ?? 0) / MILLI);

/** A Decimal for messages, like formatDecimal: 12.5 → 12.50. */
export const showDecimal = (d: Decimal): string => formatDecimal(Number(decimalText(d)));
