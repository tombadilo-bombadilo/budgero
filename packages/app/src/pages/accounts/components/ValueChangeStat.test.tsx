import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ValueChangeStat } from './ValueChangeStat';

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

describe('ValueChangeStat', () => {
  beforeEach(() => {
    mocks.history = [
      { Date: '2026-12-09', OldRate: 1.09, NewRate: 1.1, DeltaConverted: 5_000 },
      { Date: '2026-12-11', OldRate: 1.1, NewRate: 1.0844, DeltaConverted: -14_157 },
    ];
  });

  it('renders as a full-width row and opens the detail popover on click', async () => {
    const user = userEvent.setup();
    render(
      <ValueChangeStat
        accountId={149}
        summary={{ total: -15_000, last30Days: -9_157, lastDate: '2026-12-11' }}
        onBudget
        formatBudgetMilliAmount={(m) => `$${(m / 1000).toFixed(2)}`}
        formatRate={(r) => r.toFixed(4)}
        accountCurrency="EUR"
        budgetCurrency="USD"
        size="sm"
        variant="row"
      />
    );

    const trigger = screen.getByRole('button', { name: 'Value change details' });
    expect(trigger).toHaveTextContent('Value change (30d)');
    expect(trigger).toHaveTextContent('$-9.16');

    await user.click(trigger);

    expect(await screen.findByText('Last 30 days')).toBeVisible();
    expect(screen.getByText('All time')).toBeVisible();
    expect(screen.getByText('1 EUR = 1.0844 USD')).toBeVisible();
  });
});
