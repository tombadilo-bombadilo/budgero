import type { I18n } from '@lingui/core';
import { isCryptoCurrency, scaledToDecimal } from '@budgero/core/browser';
import { formatNativeAmount } from './currency-utils';

/**
 * A stored amount in the app language's number format ("10,84" in German),
 * two decimals for fiat; crypto keeps its own decimals.
 */
export function formatLocalAmount(i18n: I18n, amount: number, currency: string): string {
  if (isCryptoCurrency(currency)) return formatNativeAmount(amount, currency);
  return i18n.number(scaledToDecimal(amount, currency), {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

/**
 * An exchange rate to read (not to compute with), in the app language:
 * up to 6 decimals, or 6 significant digits for tiny rates (USD → BTC).
 */
export function formatLocalRate(i18n: I18n, rate: number): string {
  if (!Number.isFinite(rate)) return '';
  return Math.abs(rate) >= 1
    ? i18n.number(rate, { minimumFractionDigits: 2, maximumFractionDigits: 6, useGrouping: false })
    : i18n.number(rate, { maximumSignificantDigits: 6, useGrouping: false });
}
