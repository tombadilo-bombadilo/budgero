import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi, beforeAll } from 'vitest';
import type { GetTransactionsByAccountRow } from '@budgero/core/browser';
import { MobileTransactionList } from './MobileTransactionList';

vi.mock('@entities/account/api/useAccounts', () => ({ useAccounts: () => ({ data: [] }) }));
vi.mock('@entities/transaction/api/useTransactions', () => ({
  useDeleteTransaction: () => ({ mutateAsync: vi.fn() }),
}));
vi.mock('@features/transactions/api/useTransactionCellCommit', () => ({
  useTransactionCellCommit: () => vi.fn(),
}));
vi.mock('@features/transactions/ui/mobile-transaction-card', () => ({
  MobileTransactionCard: ({ transaction }: { transaction: GetTransactionsByAccountRow }) => (
    <div data-testid="tx-card">{transaction.ID}</div>
  ),
}));

beforeAll(() => {
  globalThis.IntersectionObserver = class {
    observe() {}

    unobserve() {}

    disconnect() {}

    takeRecords() {
      return [];
    }

    root = null;

    rootMargin = '';

    thresholds = [];
  } as unknown as typeof IntersectionObserver;
});

const tx = (id: number) =>
  ({ ID: id, Date: '2026-12-11', Account: 'Checking' }) as unknown as GetTransactionsByAccountRow;

describe('MobileTransactionList (Tight)', () => {
  it('renders a list shorter than the first window without a render loop', () => {
    const fmt = new Intl.NumberFormat('en-US');
    render(
      <MobileTransactionList
        transactions={[tx(3), tx(2), tx(1)]}
        rowSelection={{}}
        page={0}
        pageSize={25}
        isPending={false}
        accountLocalizer={fmt}
        globalLocalizer={fmt}
        currentFormatter={fmt}
        transactionCurrencyDisplay="account"
        getPrimaryInflow={() => 0}
        getPrimaryOutflow={() => 0}
        getSecondaryInflow={() => 0}
        getSecondaryOutflow={() => 0}
        onCellCommit={vi.fn()}
        onSelectionChange={vi.fn()}
        budgetId={1}
        hasNextPage={false}
        hasPreviousPage={false}
        onNextPage={vi.fn()}
        onPreviousPage={vi.fn()}
        currentPage={1}
        totalPages={1}
        tight
      />
    );
    expect(screen.getAllByTestId('tx-card')).toHaveLength(3);
  });
});
