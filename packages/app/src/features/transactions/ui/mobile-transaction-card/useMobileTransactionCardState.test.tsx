import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GetTransactionsByAccountRow } from '@budgero/core/browser';
import { useUiStore } from '@shared/store/useUiStore';
import { useMobileTransactionCardState } from './useMobileTransactionCardState';
import { useReconciledEditConfirmStore } from '../reconciled-edit/reconciled-edit-confirm';

const state = vi.hoisted(() => ({
  splits: [] as Record<string, unknown>[],
  upsert: vi.fn(),
  clear: vi.fn(),
}));

vi.mock('@entities/transaction/api/useTransactions', () => ({
  useTransactionSplits: () => ({ data: state.splits, isLoading: false }),
  useUpsertSplits: () => ({ mutateAsync: state.upsert, isPending: false }),
  useClearSplits: () => ({ mutateAsync: state.clear, isPending: false }),
  useUpdateTransactionColumn: () => ({ mutateAsync: core.updateColumn, isPending: false }),
}));
vi.mock('@entities/account/api/useAccounts', () => ({
  useAccounts: () => ({
    data: [
      { ID: 1, Name: 'Checking', Currency: 'USD', OnBudget: true },
      { ID: 5, Name: 'Euro', Currency: 'EUR', OnBudget: true },
    ],
    isLoading: false,
  }),
}));
vi.mock('@entities/currency/lib/currency-utils', () => ({
  getExchangeRate: vi.fn(async () => 0.9),
}));
const core = vi.hoisted(() => ({
  unlocked: [] as number[],
  noRate: false,
  updateColumn: vi.fn(),
}));
vi.mock('@shared/runtime/global', () => ({
  getRuntime: () => ({
    services: () => ({
      transactions: {
        getTransactionByID: () => ({ AccountID: 1, BudgetID: 1, Date: '2026-03-10' }),
        splitSaveUnlocksMirrors: async () => core.unlocked,
      },
      splits: {
        quoteMirrorAmounts: async (_p: unknown, lines: unknown[]) => {
          if (core.noRate) {
            throw Object.assign(new Error('no rate'), {
              code: 'SPLIT_MIRROR_RATE_MISSING',
              fromCurrency: 'EUR',
              toCurrency: 'USD',
            });
          }
          return lines.map(() => null);
        },
      },
    }),
  }),
}));

const transaction = {
  ID: 10,
  AccountID: 1,
  Date: '2026-03-10',
  Category: 'Split',
  InflowConverted: 0,
  OutflowConverted: 10_000,
} as unknown as GetTransactionsByAccountRow;

const mirror = {
  InflowNative: 8_800,
  OutflowNative: 0,
  InflowConverted: 9_700,
  OutflowConverted: 0,
};

function setup() {
  return renderHook(() =>
    useMobileTransactionCardState({
      transaction,
      budgetId: 1,
      getPrimaryInflow: (row) => row.InflowConverted,
      getPrimaryOutflow: (row) => row.OutflowConverted,
      amountCurrency: 'converted',
    })
  );
}

describe('mobile split editor transfer lines', () => {
  beforeEach(() => {
    state.upsert.mockReset().mockResolvedValue(undefined);
    useReconciledEditConfirmStore.setState({ pending: null });
    // Budget display mode: the line amounts are in the budget currency.
    useUiStore.setState({
      selectedBudget: { ID: 1, DisplayCurrency: 'USD' } as never,
    });
  });

  it('saves the received amount of a cross-currency line and locks its category', async () => {
    state.splits = [
      {
        ID: 1,
        CategoryID: null,
        TransferAccountID: 5,
        Memo: '',
        Payee: '',
        InflowConverted: 0,
        OutflowConverted: 10_000,
        Mirror: mirror,
        MirrorPinned: true,
      },
    ];
    const { result } = setup();
    act(() => result.current.initEditSplitsFromExisting());
    const [line] = result.current.editSplits!;
    expect(result.current.splitCategoryMode(line)).toBe('transfer-locked');
    expect(result.current.splitReceivedTarget(line)?.Name).toBe('Euro');
    act(() => result.current.updateSplitLine(0, { received_amount: 8_500, received_auto: false }));
    await act(() => result.current.saveSplits());
    expect(state.upsert.mock.calls[0][0].splits[0]).toMatchObject({
      transfer_account_id: 5,
      received_amount: 8_500,
    });
  });

  it('asks before unlocking a reconciled mirror, and keeps editing when cancelled', async () => {
    state.splits = [
      {
        ID: 1,
        CategoryID: null,
        TransferAccountID: 5,
        Memo: '',
        Payee: '',
        InflowConverted: 0,
        OutflowConverted: 10_000,
        Mirror: mirror,
        MirrorPinned: true,
        MirrorReconciled: true,
      },
    ];
    core.unlocked = [99];
    const { result } = setup();
    act(() => result.current.initEditSplitsFromExisting());
    act(() => result.current.updateSplitLine(0, { received_amount: 8_500, received_auto: false }));
    let saving: Promise<void> | undefined;
    act(() => {
      saving = result.current.saveSplits();
    });
    await waitFor(() => expect(useReconciledEditConfirmStore.getState().pending?.kind).toBe('row'));
    act(() => useReconciledEditConfirmStore.getState().settle(false));
    await act(() => saving!);
    expect(state.upsert).not.toHaveBeenCalled();
    expect(result.current.editSplits).not.toBeNull();
    core.unlocked = [];
  });

  it('an entered received amount scales with its line and is sent as entered', async () => {
    state.splits = [
      {
        ID: 1,
        CategoryID: null,
        TransferAccountID: 5,
        Memo: '',
        Payee: '',
        InflowConverted: 0,
        OutflowConverted: 10_000,
        Mirror: mirror,
        MirrorPinned: true,
      },
    ];
    const { result } = setup();
    act(() => result.current.initEditSplitsFromExisting());
    act(() => result.current.updateSplitLine(0, { outflow: 12_500 }));
    expect(result.current.editSplits![0]).toMatchObject({
      received_amount: 11_000,
      received_auto: false,
    });
    act(() => result.current.setSplitTarget(12_500));
    await act(() => result.current.saveSplits());
    expect(state.upsert.mock.calls[0][0].splits[0]).toMatchObject({ received_amount: 11_000 });
  });

  it('estimates the received amount when the line amount changes', async () => {
    state.splits = [
      {
        ID: 1,
        CategoryID: null,
        TransferAccountID: 5,
        Memo: '',
        Payee: '',
        InflowConverted: 0,
        OutflowConverted: 10_000,
        Mirror: mirror,
        MirrorPinned: false,
      },
    ];
    const { result } = setup();
    act(() => result.current.initEditSplitsFromExisting());
    expect(result.current.editSplits![0].received_amount).toBe(8_800);
    act(() => result.current.updateSplitLine(0, { outflow: 20_000 }));
    await waitFor(() => expect(result.current.editSplits![0].received_amount).toBe(18_000));
  });

  it('an untouched estimate is not sent, and a missing amount explains the disabled Save', async () => {
    state.splits = [
      {
        ID: 1,
        CategoryID: null,
        TransferAccountID: 5,
        Memo: '',
        Payee: '',
        InflowConverted: 0,
        OutflowConverted: 10_000,
        Mirror: mirror,
        MirrorPinned: false,
      },
    ];
    const { result } = setup();
    act(() => result.current.initEditSplitsFromExisting());
    await act(() => result.current.saveSplits());
    expect(state.upsert.mock.calls[0][0].splits[0]).toMatchObject({ received_amount: null });

    act(() => result.current.initEditSplitsFromExisting());
    act(() => result.current.updateSplitLine(0, { received_amount: null, received_auto: false }));
    expect(result.current.splitSaveHint).toBe('Enter the amount received in Euro');
    expect(result.current.splitSaveDisabled).toBe(true);
  });

  it('a missing rate stops the save before the new total is written', async () => {
    state.splits = [
      {
        ID: 1,
        CategoryID: null,
        TransferAccountID: 5,
        Memo: '',
        Payee: '',
        InflowConverted: 0,
        OutflowConverted: 10_000,
        Mirror: mirror,
        MirrorPinned: true,
      },
    ];
    core.noRate = true;
    core.updateColumn.mockReset();
    const { result } = setup();
    act(() => result.current.initEditSplitsFromExisting());
    act(() => result.current.setSplitTarget(12_000));
    act(() => result.current.updateSplitLine(0, { outflow: 12_000 }));
    await act(() => result.current.saveSplits());
    expect(core.updateColumn).not.toHaveBeenCalled();
    expect(state.upsert).not.toHaveBeenCalled();
    expect(result.current.editSplits).not.toBeNull();
    core.noRate = false;
  });
});

describe('mobile split editor save', () => {
  const plain = (fields: Record<string, unknown>) => ({
    ID: 1,
    CategoryID: 4,
    TransferAccountID: null,
    Memo: 'm',
    Payee: 'p',
    InflowConverted: 0,
    OutflowConverted: 10_000,
    ...fields,
  });

  beforeEach(() => {
    state.upsert.mockReset().mockResolvedValue(undefined);
    state.clear.mockReset().mockResolvedValue(undefined);
    core.updateColumn.mockReset().mockResolvedValue(undefined);
    useReconciledEditConfirmStore.setState({ pending: null });
    useUiStore.setState({ selectedBudget: { ID: 1, DisplayCurrency: 'USD' } as never });
  });

  it('sends every line field and keeps the total when it is unchanged', async () => {
    state.splits = [
      plain({ OutflowConverted: 6_000 }),
      plain({ ID: 2, CategoryID: 7, Memo: '', Payee: '', OutflowConverted: 4_000 }),
    ];
    const { result } = setup();
    act(() => result.current.initEditSplitsFromExisting());
    expect(result.current.splitSaveDisabled).toBe(false);
    expect(result.current.remainingAmount).toBe(0);
    await act(() => result.current.saveSplits());
    expect(core.updateColumn).not.toHaveBeenCalled();
    expect(state.upsert.mock.calls[0][0]).toEqual({
      transactionId: 10,
      amountCurrency: 'converted',
      splits: [
        {
          category_id: 4,
          transfer_account_id: null,
          memo: 'm',
          payee: 'p',
          inflow: 0,
          outflow: 6_000,
          order_index: 0,
          received_amount: null,
        },
        {
          category_id: 7,
          transfer_account_id: null,
          memo: '',
          payee: '',
          inflow: 0,
          outflow: 4_000,
          order_index: 1,
          received_amount: null,
        },
      ],
    });
    expect(result.current.editSplits).toBeNull();
  });

  it('writes a changed total to the parent before the lines', async () => {
    state.splits = [plain({})];
    const { result } = setup();
    act(() => result.current.initEditSplitsFromExisting());
    act(() => result.current.setSplitTarget(12_000));
    expect(result.current.splitSaveDisabled).toBe(true);
    expect(result.current.remainingAmount).toBe(-2_000);
    act(() => result.current.updateSplitLine(0, { outflow: 12_000 }));
    expect(result.current.splitSaveDisabled).toBe(false);
    await act(() => result.current.saveSplits());
    expect(core.updateColumn.mock.calls.map((call) => call[0])).toEqual([
      { transactionId: 10, column: 'InflowConverted', value: 0, accountId: 1 },
      { transactionId: 10, column: 'OutflowConverted', value: 12_000, accountId: 1 },
    ]);
    expect(state.upsert.mock.calls[0][0].splits[0]).toMatchObject({ outflow: 12_000 });
  });

  it('keeps Save off for unbalanced or two-sided lines, and an empty new split', () => {
    state.splits = [plain({})];
    const { result } = setup();
    act(() => result.current.initEditSplitsFromExisting());
    act(() => result.current.updateSplitLine(0, { inflow: 5, outflow: 10_000 }));
    expect(result.current.splitSaveDisabled).toBe(true);
    act(() => result.current.updateSplitLine(0, { inflow: 0, outflow: 9_000 }));
    expect(result.current.splitSaveDisabled).toBe(true);
    expect(result.current.remainingAmount).toBe(-1_000);
    act(() => result.current.startEditSplits());
    expect(result.current.isClearingSplits).toBe(true);
    expect(result.current.splitSaveDisabled).toBe(false);
  });

  it('removing every line clears the splits', async () => {
    state.splits = [plain({})];
    const { result } = setup();
    act(() => result.current.initEditSplitsFromExisting());
    act(() => result.current.removeSplitLine(0));
    await act(() => result.current.saveSplits());
    expect(state.clear).toHaveBeenCalledWith({ transactionId: 10 });
    expect(state.upsert).not.toHaveBeenCalled();
  });
});
