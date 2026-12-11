import { describe, expect, it } from 'vitest';
import { refreshTransferAmountsMemo } from '@features/transactions/lib/transfer-amounts-memo';

describe('refreshTransferAmountsMemo', () => {
  const memo = 'USD Checking → Euro Account: rent (25.00 USD → 10.00 EUR)';

  it('rewrites the amounts note and keeps the text before it', () => {
    expect(refreshTransferAmountsMemo(memo, 25_000, 'USD', 20_000, 'EUR')).toBe(
      'USD Checking → Euro Account: rent (25.00 USD → 20.00 EUR)'
    );
  });

  it('leaves memos without a matching note alone', () => {
    expect(refreshTransferAmountsMemo(memo, 25_000, 'USD', 10_000, 'EUR')).toBeNull();
    expect(refreshTransferAmountsMemo('groceries', 25_000, 'USD', 20_000, 'EUR')).toBeNull();
    expect(refreshTransferAmountsMemo(memo, 25_000, 'GBP', 20_000, 'EUR')).toBeNull();
    expect(refreshTransferAmountsMemo(null, 25_000, 'USD', 20_000, 'EUR')).toBeNull();
  });
});
