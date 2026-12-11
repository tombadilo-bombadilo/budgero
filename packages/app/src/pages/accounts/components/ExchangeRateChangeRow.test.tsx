import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ExchangeRateChangeRow } from './ExchangeRateChangeRow';

const mocks = vi.hoisted(() => ({
  history: [] as {
    Date: string;
    OldRate: number | null;
    NewRate: number;
    DeltaConverted: number;
  }[],
}));
vi.mock('@entities/currency/api/useRevaluationSummary', () => ({
  useRevaluationHistory: () => ({ data: mocks.history }),
}));
vi.mock('@shared/lib/date-utils', async (original) => ({
  ...(await original<typeof import('@shared/lib/date-utils')>()),
  getTodayISO: () => '2026-12-11',
}));

const renderRow = (onBudget = true) =>
  render(
    <ExchangeRateChangeRow
      accountId={149}
      summary={{ total: -15_000, last30Days: -15_000, lastDate: '2026-12-11' }}
      onBudget={onBudget}
      formatBudgetMilliAmount={(m) => `$${(m / 1000).toFixed(2)}`}
      formatRate={(rate) => rate.toFixed(4)}
      accountCurrency="EUR"
      budgetCurrency="USD"
    />
  );

describe('ExchangeRateChangeRow', () => {
  beforeEach(() => {
    mocks.history = [
      { Date: '2026-12-09', OldRate: 1.09, NewRate: 1.1, DeltaConverted: -843 },
      { Date: '2026-12-11', OldRate: 2.5, NewRate: 1.0843, DeltaConverted: -14_157 },
    ];
  });

  it('shows the newest change as a read-only row, not as a transaction', () => {
    renderRow();
    const row = screen.getByTestId('exchange-rate-change-row');
    expect(row).toHaveTextContent('Exchange rate change');
    expect(row).toHaveTextContent('Today');
    expect(row).toHaveTextContent('1 EUR = 1.0843 USD');
    expect(row).toHaveTextContent('Not a transaction. Your EUR balance did not change.');
    expect(screen.getByTestId('exchange-rate-change-amount')).toHaveTextContent('$-14.16');
  });

  it('is absent for an account that was never revalued', () => {
    mocks.history = [];
    renderRow();
    expect(screen.queryByTestId('exchange-rate-change-row')).toBeNull();
  });

  it('explains the change and lists the latest ones, newest first', async () => {
    const user = userEvent.setup();
    renderRow();
    await user.click(screen.getByTestId('exchange-rate-change-row'));
    expect(await screen.findByRole('heading', { name: 'Exchange gains and losses' })).toBeVisible();
    const history = screen.getByTestId('exchange-rate-change-history');
    expect(history).toHaveTextContent(
      /Today.*\$-14\.16.*Dec 9, 2026.*\$-0\.84.*All time.*\$-15\.00/
    );
    expect(history).toHaveTextContent('these changes are included in Ready to Assign');
  });

  it('says a tracking account moves net worth, not Ready to Assign', async () => {
    const user = userEvent.setup();
    renderRow(false);
    await user.click(screen.getByTestId('exchange-rate-change-row'));
    expect(await screen.findByTestId('exchange-rate-change-history')).toHaveTextContent(
      'these changes affect net worth but not Ready to Assign'
    );
  });
});
