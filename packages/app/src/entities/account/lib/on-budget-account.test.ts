import { describe, expect, it } from 'vitest';
import { isOnBudgetAccount } from './on-budget-account';

describe('isOnBudgetAccount', () => {
  it.each(['Credit', 'Loan', 'Crypto', 'Checking'])(
    'follows the stored flag of a %s account',
    (Type) => {
      expect(isOnBudgetAccount({ Type, OnBudget: 0 })).toBe(false);
      expect(isOnBudgetAccount({ Type, OnBudget: 1 })).toBe(true);
      expect(isOnBudgetAccount({ Type, OnBudget: false })).toBe(false);
      expect(isOnBudgetAccount({ Type, OnBudget: true })).toBe(true);
    }
  );

  it('goes by the account type when the flag is missing', () => {
    expect(isOnBudgetAccount({ Type: 'Loan' })).toBe(true);
    expect(isOnBudgetAccount({ Type: 'Mortgage', OnBudget: null })).toBe(false);
  });
});
