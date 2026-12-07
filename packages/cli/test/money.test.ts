import { describe, expect, it } from 'vitest';
import { formatAmount, parseAmount, toDecimal } from '../src/money.js';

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

  it.each(['-5', '1,000.00', '12.5000', 'abc', '', '1e3', '12.'])('rejects %s', (input) =>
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
});
