import { formatNativeAmount } from '@entities/currency/lib/currency-utils';

/**
 * The amounts note a cross-currency transfer's memo ends with, as the add
 * form writes it: " (25.00 USD → 10.00 EUR)".
 */
export function transferAmountsSuffix(
  sentAmount: number,
  fromCurrency: string,
  receivedAmount: number,
  toCurrency: string
): string {
  return ` (${formatNativeAmount(sentAmount, fromCurrency)} ${fromCurrency} → ${formatNativeAmount(receivedAmount, toCurrency)} ${toCurrency})`;
}

const SUFFIX = / \(([^()]*) (\S+) → ([^()]*) (\S+)\)$/;

/**
 * The memo with its amounts note set to the transfer's current amounts, or
 * null when it needs no change (no note, a note for other currencies, or
 * already current). Text the user wrote before the note is kept.
 */
export function refreshTransferAmountsMemo(
  memo: string | null | undefined,
  sentAmount: number,
  fromCurrency: string,
  receivedAmount: number,
  toCurrency: string
): string | null {
  if (!memo) return null;
  const match = SUFFIX.exec(memo);
  if (!match || match[2] !== fromCurrency || match[4] !== toCurrency) return null;
  const next =
    memo.slice(0, match.index) +
    transferAmountsSuffix(sentAmount, fromCurrency, receivedAmount, toCurrency);
  return next === memo ? null : next;
}
