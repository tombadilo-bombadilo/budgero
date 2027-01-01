import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GetTransactionsByAccountRow } from '@budgero/core/browser';
import { TransactionRow } from './TransactionRow';
import type { TransactionEditorDirectories } from './transaction-editor-types';

vi.mock('@entities/transaction/api/useTransactions', () => ({
  useSetTransactionsCleared: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock('@entities/recurring/api/useRecurringTransactions', () => ({
  useMarkRecurringOccurrenceReady: () => ({ mutate: vi.fn(), isPending: false }),
  useSkipRecurringOccurrence: () => ({ mutate: vi.fn(), isPending: false }),
  useRecurringTemplates: () => ({ data: [] }),
}));
vi.mock('@shared/contexts/HideZeroAmountsContext', () => ({
  useHideZeroAmountsEnabled: () => false,
}));
vi.mock('@shared/contexts/RegisterDisplayContext', () => ({
  useRegisterDisplay: () => ({ showTime: false }),
}));
vi.mock('@shared/store/useUiStore', () => ({
  useUiStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({
      privacyMaskNumbers: false,
      selectedAccount: null,
      selectedBudget: null,
    }),
}));

const formatter = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const emptyDirectories: TransactionEditorDirectories = {
  accounts: [],
  categories: [],
  categoryGroups: [],
  labels: [],
  payees: [],
  monthlyRows: [],
  readyToAssignAmount: 0,
};

function makeTransaction(
  overrides: Partial<GetTransactionsByAccountRow> = {}
): GetTransactionsByAccountRow {
  return {
    ID: 1,
    Date: '2026-01-15',
    Memo: 'Coffee',
    Account: 'Checking',
    AccountID: 1,
    Payee: 'Cafe',
    Category: 'Dining',
    CategoryID: 1,
    InflowConverted: 0,
    OutflowConverted: 5000,
    InflowNative: 0,
    OutflowNative: 5000,
    Cleared: true,
    Reconciled: true,
    TransferID: '',
    ...overrides,
  } as GetTransactionsByAccountRow;
}

function renderRow(overrides: Partial<GetTransactionsByAccountRow> = {}) {
  const { container } = render(
    <table>
      <tbody>
        <TransactionRow
          transaction={makeTransaction(overrides)}
          isSelected={false}
          isRowPending={false}
          budgetId={1}
          columns={['date', 'memo', 'payee', 'label', 'category', 'inflow', 'outflow']}
          editorDirectories={emptyDirectories}
          editingColumn={null}
          currentFormatter={formatter}
          accountLocalizer={formatter}
          globalLocalizer={formatter}
          transactionCurrencyDisplay="budget"
          getPrimaryInflow={(tx) => tx.InflowConverted}
          getPrimaryOutflow={(tx) => tx.OutflowConverted}
          getSecondaryInflow={(tx) => tx.InflowNative ?? 0}
          getSecondaryOutflow={(tx) => tx.OutflowNative ?? 0}
          onCellCommit={vi.fn()}
          onCheckboxPointerDown={vi.fn()}
          rowIndex={0}
          onCheckboxChange={vi.fn()}
          onSplitView={vi.fn()}
          onSplitCreate={vi.fn()}
          onActivateCell={vi.fn()}
          onDeactivateCell={vi.fn()}
        />
      </tbody>
    </table>
  );
  const cells = container.querySelectorAll('td');
  const statusGrid = cells[cells.length - 1].firstElementChild!;
  const [recurringSlot, primarySlot, futureSlot] = Array.from(statusGrid.children);
  return { recurringSlot, primarySlot, futureSlot };
}

describe('TransactionRow Status column layout', () => {
  afterEach(cleanup);

  it('keeps the reconciled button centered in the middle slot for non-recurring rows', () => {
    const { recurringSlot, primarySlot, futureSlot } = renderRow({
      RecurringTransactionID: undefined,
      Reconciled: true,
    });
    expect(recurringSlot.children).toHaveLength(0);
    expect(primarySlot).toContainElement(
      screen.getByRole('button', { name: 'Reconciled transaction' })
    );
    expect(futureSlot.children).toHaveLength(0);
  });

  it('places the recurring indicator in the left slot without shifting the reconciled button', () => {
    const { recurringSlot, primarySlot, futureSlot } = renderRow({
      RecurringTransactionID: 42,
      Reconciled: true,
    });
    expect(recurringSlot).toContainElement(
      screen.getByRole('img', { name: 'Recurring transaction' })
    );
    expect(primarySlot).toContainElement(
      screen.getByRole('button', { name: 'Reconciled transaction' })
    );
    expect(futureSlot.children).toHaveLength(0);
  });

  it('places the future indicator in the right slot without shifting the cleared toggle', () => {
    const { recurringSlot, primarySlot, futureSlot } = renderRow({
      Date: '2999-01-01',
      RecurringTransactionID: undefined,
      Reconciled: false,
      Cleared: false,
    });
    expect(recurringSlot.children).toHaveLength(0);
    expect(primarySlot).toContainElement(
      screen.getByRole('button', { name: 'Uncleared — mark as cleared' })
    );
    expect(futureSlot).toContainElement(screen.getByRole('button', { name: 'Future transaction' }));
  });

  it('keeps recurring, primary status, and future in fixed slots when all three are present', () => {
    const { recurringSlot, primarySlot, futureSlot } = renderRow({
      Date: '2999-01-01',
      RecurringTransactionID: 42,
      Reconciled: true,
    });
    expect(recurringSlot).toContainElement(
      screen.getByRole('img', { name: 'Recurring transaction' })
    );
    expect(primarySlot).toContainElement(
      screen.getByRole('button', { name: 'Reconciled transaction' })
    );
    expect(futureSlot).toContainElement(screen.getByRole('button', { name: 'Future transaction' }));
  });
});
