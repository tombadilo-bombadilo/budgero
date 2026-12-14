import { describe, expect, it } from 'vitest';
import { roundToMinorUnit } from '../src/currencies/index.js';

describe('roundToMinorUnit', () => {
  it('rounds fiat to the currency’s smallest shown unit', () => {
    expect(roundToMinorUnit(10_843, 'USD')).toBe(10_840);
    expect(roundToMinorUnit(10_845, 'USD')).toBe(10_850);
    expect(roundToMinorUnit(-14_157, 'USD')).toBe(-14_160);
    expect(roundToMinorUnit(1_499, 'JPY')).toBe(1_000);
    expect(roundToMinorUnit(1_234, 'KWD')).toBe(1_234);
  });

  it('leaves crypto alone', () => {
    expect(roundToMinorUnit(12_345_678, 'BTC')).toBe(12_345_678);
  });
});
