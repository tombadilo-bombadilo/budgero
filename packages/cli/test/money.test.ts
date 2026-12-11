import { describe, expect, it } from 'vitest';
import {
  decimalsOf,
  formatAmount,
  formatDecimal,
  parseAmount,
  parseDecimal,
  scaleOf,
  toDecimal,
  toUnits,
} from '../src/money.js';

describe('money (milliunits: 1.00 = 1000)', () => {
  it.each([
    ['12', 12000],
    ['12.5', 12500],
    ['12.50', 12500],
    ['12,50', 12500],
    ['0.005', 5],
    ['0.1', 100],
    ['1000000', 1000000000],
    ['007.25', 7250],
  ])('parses %s', (input, milli) => expect(parseAmount(input)).toBe(milli));

  it.each(['-5', '1,000.00', '12.5001', 'abc', '', '1e3', '12.'])('rejects %s', (input) =>
    expect(() => parseAmount(input)).toThrow()
  );

  it('parses numbers without float drift', () => {
    expect(parseAmount(0.1 + 0.2)).toBe(300);
    expect(parseAmount(19.99)).toBe(19990);
    expect(() => parseAmount(1.0005)).toThrow(/3 decimals/);
    expect(() => parseAmount(-1)).toThrow();
  });

  it('refuses zero unless allowed', () => {
    expect(() => parseAmount('0')).toThrow();
    expect(parseAmount('0', { allowZero: true })).toBe(0);
  });

  it('formats', () => {
    expect(formatAmount(12500)).toBe('12.50');
    expect(formatAmount(-1234500)).toBe('-1,234.50');
    expect(formatAmount(5)).toBe('0.005');
    expect(formatAmount(0)).toBe('0.00');
    expect(toDecimal(12345)).toBe(12.345);
  });

  it('formats decimals with 2 to 8 places', () => {
    expect(formatDecimal(0.00012345)).toBe('0.00012345');
    expect(formatDecimal(-0.5)).toBe('-0.50');
    expect(formatDecimal(1234567.1)).toBe('1,234,567.10');
  });
});

describe('amounts in a currency (finding 1)', () => {
  it('fiat: at most 2 decimals (none for JPY), stored in milliunits', () => {
    expect(toUnits(parseDecimal('12.34'), 'USD')).toBe(12340);
    expect(toUnits(parseDecimal(1.5), 'EUR')).toBe(1500);
    expect(() => toUnits(parseDecimal('1.005'), 'USD')).toThrow(
      'USD amounts have at most 2 decimals'
    );
    expect(() => toUnits(parseDecimal(0.005), 'usd')).toThrow(
      'USD amounts have at most 2 decimals'
    );
    expect(toUnits(parseDecimal('1500'), 'JPY')).toBe(1_500_000);
    expect(() => toUnits(parseDecimal('1.5'), 'JPY')).toThrow('JPY amounts are whole numbers');
    expect(toUnits(parseDecimal('1.50'), 'USD')).toBe(1500); // trailing zeros are not decimals
  });

  it('crypto: up to 8 decimals, stored at 1e8 per unit', () => {
    expect(scaleOf('BTC')).toBe(100_000_000);
    expect(decimalsOf('btc')).toBe(8);
    expect(toUnits(parseDecimal('0.00000001'), 'BTC')).toBe(1);
    expect(toUnits(parseDecimal('0.5'), 'BTC')).toBe(50_000_000);
    expect(toDecimal(150_000_000, 'BTC')).toBe(1.5);
  });

  it('a JSON number with float noise reads as what was meant', () => {
    expect(toUnits(parseDecimal(0.1 + 0.2), 'USD')).toBe(300);
    expect(toUnits(parseDecimal(19.99), 'USD')).toBe(19990);
  });
});
