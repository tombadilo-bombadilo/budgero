import { describe, expect, it } from 'vitest';
import { loanCategoryName, loansPaidByLines, type LoanLine } from './loan-lines';

const checking = { ID: 1, Name: 'Checking', Currency: 'USD', OnBudget: 1, Type: 'checking' };
const loan = {
  ID: 2,
  Name: 'Car Loan',
  Currency: 'USD',
  OnBudget: 1,
  Type: 'loan',
  BalanceNative: -100_000,
  Metadata: '{"linked_category_id":40}',
};
const euroLoan = { ...loan, ID: 3, Name: 'Euro loan', Currency: 'EUR', BalanceNative: -50_000 };
const savings = { ID: 4, Name: 'Savings', Currency: 'USD', OnBudget: 1, Type: 'savings' };
const accounts = [checking, loan, euroLoan, savings];

const pay = (transferAccountId: number | null, outflow: number, extra = {}): LoanLine => ({
  transferAccountId,
  inflow: 0,
  outflow,
  ...extra,
});
const paid = (...args: Parameters<typeof loansPaidByLines>) =>
  loansPaidByLines(...args).map((account) => account?.Name);

describe('loansPaidByLines', () => {
  it('names the loan only for money going out to it', () => {
    expect(
      paid(
        [pay(2, 40_000), pay(4, 1_000), pay(null, 1_000), { ...pay(2, 0), inflow: 5_000 }],
        checking,
        accounts
      )
    ).toEqual(['Car Loan', undefined, undefined, undefined]);
  });

  it('a new line without an amount already shows the loan', () => {
    expect(paid([pay(2, 0)], checking, accounts)).toEqual(['Car Loan']);
  });

  it('stops when the lines before used up the debt', () => {
    expect(paid([pay(2, 60_000), pay(2, 60_000), pay(2, 1_000)], checking, accounts)).toEqual([
      'Car Loan',
      'Car Loan',
      undefined,
    ]);
  });

  it('counts a payment to a loan in another currency by what the loan received', () => {
    const lines = [pay(3, 60_000, { receivedAmount: 50_000 }), pay(3, 1_000)];
    expect(paid(lines, checking, accounts)).toEqual(['Euro loan', undefined]);
  });

  it("gives an edited split's own saved payment back to the debt", () => {
    const settled = { ...loan, BalanceNative: 0 };
    const lines = [pay(2, 100_000)];
    expect(paid(lines, checking, [settled])).toEqual([undefined]);
    expect(paid(lines, checking, [settled], lines)).toEqual(['Car Loan']);
  });

  it('is off for an off-budget loan and from a loan or an off-budget account', () => {
    const lines = [pay(2, 1_000)];
    expect(paid(lines, checking, [{ ...loan, OnBudget: 0 }])).toEqual([undefined]);
    expect(paid(lines, { ...checking, OnBudget: 0 }, accounts)).toEqual([undefined]);
    expect(paid(lines, euroLoan, accounts)).toEqual([undefined]);
  });
});

it('names the linked category, or the one the core will create', () => {
  expect(loanCategoryName(loan, [{ ID: 40, Name: 'Car payments' }])).toBe('Car payments');
  expect(loanCategoryName({ ...loan, Metadata: '{}' }, [])).toBe('Car Loan');
});
