import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { LiabilityInfo } from '../account-page.utils';
import { AccountSummaryCards } from './AccountSummaryCards';

// jsdom has no layout: skip the drawer's chart and stub ResizeObserver (slider).
vi.mock('@shared/ui/echart', () => ({ EChart: () => null }));
globalThis.ResizeObserver ??= class {
  observe() {}

  unobserve() {}

  disconnect() {}
} as unknown as typeof ResizeObserver;

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const stats = { recentCount: 0, totalInflow: 0, totalOutflow: 0 };
const loan = {
  outstanding: 10_000_000,
  apr: 0,
  minPayment: 1_000_000,
  isLiability: true,
} as LiabilityInfo;

describe('AccountSummaryCards', () => {
  it('shows a recovery fallback instead of throwing for unsafe stored money', () => {
    render(
      <AccountSummaryCards
        accountId={1}
        displayBalanceToday={37_509_668_817_561_350_000}
        displayClearedBalance={2_500}
        transactionStats={{ recentCount: 1, totalInflow: 1_000, totalOutflow: 0 }}
        displayLiabilityInfo={null}
        balanceAccountToday={0}
        formatter={new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })}
      />
    );

    expect(screen.getByText('Invalid amount')).toBeInTheDocument();
    expect(screen.getByText('$1.00')).toBeInTheDocument();
    expect(screen.getByText('Cleared').nextElementSibling).toHaveTextContent('$2.50');
  });

  it('shows the payoff row for an outstanding liability', () => {
    render(
      <AccountSummaryCards
        accountId={1}
        displayBalanceToday={-10_000_000}
        displayClearedBalance={-10_000_000}
        transactionStats={stats}
        displayLiabilityInfo={loan}
        balanceAccountToday={-10_000_000}
        formatter={usd}
      />
    );

    const row = screen.getByRole('button', { name: /payoff plan/i });
    expect(row).toHaveTextContent('$1,000.00/mo');
    expect(screen.queryByText('Paid off - congratulations!')).not.toBeInTheDocument();
  });

  it('shows the paid-off note instead of the payoff row', () => {
    render(
      <AccountSummaryCards
        accountId={1}
        displayBalanceToday={5_000}
        displayClearedBalance={5_000}
        transactionStats={stats}
        displayLiabilityInfo={loan}
        balanceAccountToday={5_000}
        formatter={usd}
      />
    );

    expect(screen.getByText('Paid off - congratulations!')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /payoff plan/i })).not.toBeInTheDocument();
  });

  it("starts from the next loan's own payment after one was tried on another loan", async () => {
    const user = userEvent.setup();
    const page = (accountId: number, minPayment: number) => (
      <AccountSummaryCards
        accountId={accountId}
        displayBalanceToday={-10_000_000}
        displayClearedBalance={-10_000_000}
        transactionStats={stats}
        displayLiabilityInfo={{ ...loan, minPayment }}
        balanceAccountToday={-10_000_000}
        formatter={usd}
      />
    );
    const { rerender } = render(page(1, 1_000_000));
    await user.click(screen.getByRole('button', { name: /payoff plan/i }));
    const slider = (await screen.findAllByRole('slider'))[0];
    slider.focus();
    await user.keyboard('{End}{Escape}');
    const row = () => screen.getByRole('button', { name: /payoff plan/i });
    await vi.waitFor(() => expect(row()).toHaveTextContent('$10,000.00/mo'));

    rerender(page(2, 500_000));
    expect(row()).toHaveTextContent('$500.00/mo');
  });
});
