import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Account } from '@budgero/core/browser';
import type {
  BulkRowResult,
  BulkTransferPlan,
  BulkTransferRow,
} from '@features/transactions/lib/bulk-transfer';
import { BulkTransferDialog } from './BulkTransferDialog';

const sheets = vi.hoisted(() => ({ on: false }));
vi.mock('@shared/hooks/useSheetPickers', () => ({
  useSheetPickers: () => sheets.on,
  prefersSheets: () => sheets.on,
}));

beforeAll(() => {
  class ResizeObserverStub {
    observe() {}

    unobserve() {}

    disconnect() {}
  }
  vi.stubGlobal('ResizeObserver', ResizeObserverStub);
  Element.prototype.scrollIntoView = () => {};
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
});

beforeEach(() => {
  sheets.on = false;
});

const account = (ID: number, Name: string, extra: Partial<Account> = {}) =>
  ({
    ID,
    Name,
    Currency: 'USD',
    OnBudget: true,
    Archived: false,
    BalanceNative: 100_000,
    ...extra,
  }) as Account;
const checking = account(1, 'Checking');
const savings = account(2, 'Savings');
const accounts = [checking, savings, account(3, 'Old', { Archived: true })];

const row = (id: number, result: BulkRowResult): BulkTransferRow => {
  const transaction = {
    ID: id,
    BudgetID: 1,
    AccountID: 1,
    Date: '2026-09-10',
    Memo: '',
    CategoryID: 5,
    OutflowNative: 2000,
  };
  return {
    id,
    date: '2026-09-10',
    title: `Round-up ${id}`,
    flow: { isOutflow: true, amount: 2000 },
    transaction,
    category: 'Uncategorized',
    result,
  };
};
const linked = row(1, {
  kind: 'link',
  match: {
    transaction: { ...row(9, { kind: 'create', counterpartAmount: 1 }).transaction!, AccountID: 2 },
    category: 'Uncategorized',
    payee: 'Bank in',
    amount: 2000,
  },
});
const plan: BulkTransferPlan = {
  ownAccount: checking,
  targetAccount: savings,
  rows: [
    linked,
    row(2, { kind: 'create', counterpartAmount: 2000 }),
    row(3, { kind: 'create', counterpartAmount: 2000 }),
    row(4, { kind: 'skip', reason: 'several-matches' }),
    row(5, { kind: 'skip', reason: 'reconciled' }),
  ],
};

function setup(shown = plan, onConfirm = vi.fn().mockResolvedValue(true)) {
  const props = {
    open: true,
    onOpenChange: vi.fn(),
    ownAccount: checking,
    selectedCount: shown.rows.length,
    accounts,
    loadPlan: vi.fn().mockResolvedValue(shown),
    onConfirm,
    progress: null,
  };
  const view = render(<BulkTransferDialog {...props} />);
  return { user: userEvent.setup(), props, view };
}

async function pickSavings(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('combobox', { name: 'Other account' }));
  await user.click(await screen.findByRole('option', { name: 'Savings' }));
  return screen.findByRole('list', { name: 'Preview' });
}

describe('BulkTransferDialog', () => {
  it('previews every row with totals, reasons and balances, then confirms once', async () => {
    const { user, props } = setup();
    await user.click(screen.getByRole('combobox', { name: 'Other account' }));
    expect(screen.queryByRole('option', { name: 'Old' })).not.toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Checking' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('option', { name: 'Savings' }));

    const list = await screen.findByRole('list', { name: 'Preview' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(5);
    expect(list).toHaveTextContent(/Links to Bank in/);
    expect(list).toHaveTextContent(/Adds \+2\.00 USD to Savings/);
    expect(list).toHaveTextContent(/More than one possible match in Savings/);
    expect(list).toHaveTextContent(/Reconciled transactions can't be converted/);
    expect(screen.getByRole('button', { name: /^Add\s*2$/ })).toBeInTheDocument();
    expect(screen.getByText(/100\.00 →/)).toHaveTextContent('100.00 → 104.00 USD');
    expect(screen.getByText(/no change/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /^Skip\s*2$/ }));
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);

    await user.click(screen.getByRole('button', { name: 'Convert 3 transactions' }));
    expect(props.onConfirm).toHaveBeenCalledExactlyOnceWith(plan);
    await waitFor(() => expect(props.onOpenChange).toHaveBeenCalledWith(false));
  });

  it('only links when adding is switched off', async () => {
    const { user, props } = setup();
    const list = await pickSavings(user);
    await user.click(screen.getByRole('switch', { name: 'Add missing transactions' }));
    expect(list).toHaveTextContent(/No matching transaction in Savings/);
    await user.click(screen.getByRole('button', { name: 'Convert 1 transaction' }));
    const [confirmed] = props.onConfirm.mock.calls[0] as [BulkTransferPlan];
    expect(confirmed.rows.map(({ result }) => result.kind)).toEqual([
      'link',
      'skip',
      'skip',
      'skip',
      'skip',
    ]);
  });

  it('stays open and loads the preview again when nothing was saved', async () => {
    const { user, props } = setup(plan, vi.fn().mockResolvedValue(false));
    await pickSavings(user);
    await user.click(screen.getByRole('button', { name: 'Convert 3 transactions' }));
    await waitFor(() => expect(props.loadPlan).toHaveBeenCalledTimes(2));
    expect(props.onOpenChange).not.toHaveBeenCalled();
  });

  it('cannot confirm when every row is skipped', async () => {
    const { user } = setup({ ...plan, rows: plan.rows.slice(3) });
    await pickSavings(user);
    expect(screen.getByRole('button', { name: 'Convert to transfers' })).toBeDisabled();
  });

  it('shows progress and blocks the buttons while it runs', async () => {
    const { user, props, view } = setup();
    await pickSavings(user);
    view.rerender(<BulkTransferDialog {...props} progress={{ done: 1, total: 3 }} />);
    expect(screen.getByRole('button', { name: /Converting 1 of 3/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
  });

  it('keeps the buttons in the sheet with a long list on a phone', async () => {
    sheets.on = true;
    const rows = Array.from({ length: 150 }, (_, index) =>
      row(index + 1, { kind: 'create', counterpartAmount: 2000 })
    );
    const { user } = setup({ ...plan, rows });
    const list = await pickSavings(user);
    expect(within(list).getAllByRole('listitem')).toHaveLength(150);
    const confirm = screen.getByRole('button', { name: 'Convert 150 transactions' });
    expect(confirm.closest('[data-slot="dialog-footer"]')).toHaveClass('sticky', 'bottom-0');
    expect(confirm.closest('[data-sheet-body]')).toContainElement(list);
  });
});
