import { describe, expect, it } from 'vitest';
import { calculateExchangeDifference, isNotableExchangeDifference } from './exchange-difference';

const base = {
  sentAmount: 25_000,
  receivedAmount: 10_000,
  sourceCurrency: 'USD',
  destinationCurrency: 'EUR',
  budgetCurrency: 'USD',
  sourceToBudgetRate: null,
  destinationToBudgetRate: 1.0843,
};

describe('calculateExchangeDifference', () => {
  it('values the received foreign amount at the market rate, in whole cents: a loss', () => {
    expect(calculateExchangeDifference(base)).toEqual({
      sentValue: 25_000,
      receivedValue: 10_840,
      difference: -14_160,
    });
  });

  it('values the sent foreign amount when the budget currency is received', () => {
    expect(
      calculateExchangeDifference({
        ...base,
        sentAmount: 100_000,
        receivedAmount: 110_000,
        sourceCurrency: 'EUR',
        destinationCurrency: 'USD',
        sourceToBudgetRate: 1.0843,
        destinationToBudgetRate: null,
      })
    ).toEqual({ sentValue: 108_430, receivedValue: 110_000, difference: 1_570 });
  });

  it('values both sides when neither is the budget currency', () => {
    expect(
      calculateExchangeDifference({
        ...base,
        sentAmount: 100_000,
        receivedAmount: 11_000_000,
        sourceCurrency: 'EUR',
        destinationCurrency: 'RSD',
        sourceToBudgetRate: 1.1,
        destinationToBudgetRate: 0.0095,
      })
    ).toEqual({ sentValue: 110_000, receivedValue: 104_500, difference: -5_500 });
  });

  it('has nothing to say without two currencies, two amounts and the rates', () => {
    expect(calculateExchangeDifference({ ...base, destinationCurrency: 'USD' })).toBeNull();
    expect(calculateExchangeDifference({ ...base, receivedAmount: 0 })).toBeNull();
    expect(calculateExchangeDifference({ ...base, destinationToBudgetRate: null })).toBeNull();
  });
});

describe('isNotableExchangeDifference', () => {
  it('ignores less than one cent either way', () => {
    expect(isNotableExchangeDifference(null)).toBe(false);
    expect(
      isNotableExchangeDifference({ sentValue: 25_000, receivedValue: 25_009, difference: 9 })
    ).toBe(false);
    expect(
      isNotableExchangeDifference({ sentValue: 25_000, receivedValue: 24_990, difference: -10 })
    ).toBe(true);
  });
});
