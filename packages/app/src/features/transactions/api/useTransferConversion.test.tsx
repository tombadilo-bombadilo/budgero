import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Account, GetTransactionsByAccountRow } from '@budgero/core/browser';
import { useTransferConversion } from './useTransferConversion';

const mocks = vi.hoisted(() => ({
  executeSpaceMutation: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
  getTransactionByID: vi.fn(),
  getTransactionLinks: vi.fn(),
  getTransactionsByTransferID: vi.fn(),
  findTransferLinkCandidates: vi.fn(),
  getDuplicateHintSettings: vi.fn(),
  getExchangeRate: vi.fn(),
}));

vi.mock('sonner', () => ({
  toast: {
    error: mocks.toastError,
    success: mocks.toastSuccess,
  },
}));

vi.mock('@entities/category/api/useCategories', () => ({
  useCategories: () => ({
    data: [
      { ID: 5, Name: 'Groceries' },
      { ID: 9, Name: 'Transfers' },
      { ID: 10, Name: 'Uncategorized' },
    ],
  }),
}));

vi.mock('@entities/currency/lib/currency-utils', async (importOriginal) => {
  const original = await importOriginal<typeof import('@entities/currency/lib/currency-utils')>();
  return {
    ...original,
    getExchangeRate: mocks.getExchangeRate,
  };
});

vi.mock('@shared/runtime/mutation-router', () => ({
  executeSpaceMutation: mocks.executeSpaceMutation,
}));

vi.mock('@shared/mutations/UndoStore', () => ({
  runUndoGroup: async (_label: string, fn: () => Promise<unknown>) => fn(),
}));

vi.mock('@shared/store/useUiStore', () => ({
  useUiStore: (selector: (s: { selectedBudget: { ID: number } }) => unknown) =>
    selector({ selectedBudget: { ID: 1 } }),
}));

vi.mock('@shared/runtime/runtime-provider', () => ({
  useRuntime: () => ({
    services: () => ({
      transactions: {
        getTransactionByID: mocks.getTransactionByID,
        getTransactionLinks: mocks.getTransactionLinks,
        getTransactionsByTransferID: mocks.getTransactionsByTransferID,
        findTransferLinkCandidates: mocks.findTransferLinkCandidates,
      },
      userMeta: {
        getDuplicateHintSettings: mocks.getDuplicateHintSettings,
      },
      importHistory: {
        duplicates: {
          identities: (id: number) => [{ operationId: `op-${id}` }],
        },
      },
    }),
  }),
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

const accounts = [
  { ID: 1, Name: 'Checking', Currency: 'USD', OnBudget: true, Archived: false },
  { ID: 2, Name: 'Savings', Currency: 'USD', OnBudget: true, Archived: false },
] as Account[];

const rows = [
  {
    ID: 41,
    AccountID: 1,
    Date: '2026-09-02',
    Payee: 'SimpleFIN Out',
    Memo: 'Transfer out',
    CategoryID: 10,
    Category: 'Uncategorized',
    Reconciled: false,
    OutflowNative: 50_000,
    OutflowConverted: 50_000,
    InflowNative: 0,
    InflowConverted: 0,
  },
  {
    ID: 77,
    AccountID: 2,
    Date: '2026-09-04',
    Payee: 'SimpleFIN In',
    Memo: 'Transfer in',
    CategoryID: 10,
    Category: 'Uncategorized',
    Reconciled: false,
    OutflowNative: 0,
    OutflowConverted: 0,
    InflowNative: 50_000,
    InflowConverted: 50_000,
  },
] as unknown as GetTransactionsByAccountRow[];

const storedById: Record<number, Record<string, unknown>> = {
  41: {
    ID: 41,
    BudgetID: 1,
    AccountID: 1,
    Date: '2026-09-02',
    Payee: 'SimpleFIN Out',
    Memo: 'Transfer out',
    CategoryID: 10,
    LabelID: null,
    Cleared: true,
    Reconciled: false,
    OutflowNative: 50_000,
    OutflowConverted: 50_000,
    InflowNative: 0,
    InflowConverted: 0,
  },
  77: {
    ID: 77,
    BudgetID: 1,
    AccountID: 2,
    Date: '2026-09-04',
    Payee: 'SimpleFIN In',
    Memo: 'Transfer in',
    CategoryID: 10,
    LabelID: null,
    Cleared: true,
    Reconciled: false,
    OutflowNative: 0,
    OutflowConverted: 0,
    InflowNative: 50_000,
    InflowConverted: 50_000,
  },
};

const NO_LINKS = { warranty: false, recurringOccurrence: false, bankReview: false };

function Harness({ onSuccess }: { onSuccess?: () => void }) {
  const conversion = useTransferConversion({ rows, accounts });
  return (
    <div>
      <button type="button" onClick={() => void conversion.requestConversion(41, 2, { onSuccess })}>
        Convert 41 to Savings
      </button>
      <button type="button" onClick={() => void conversion.requestLinkPair(41, 77, { onSuccess })}>
        Link 41 and 77
      </button>
      {conversion.dialog}
    </div>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getTransactionByID.mockImplementation(async (id: number) => storedById[id]);
  mocks.getTransactionLinks.mockResolvedValue(NO_LINKS);
  mocks.getDuplicateHintSettings.mockResolvedValue({ toleranceBps: 100, dayWindow: 7 });
  mocks.findTransferLinkCandidates.mockReturnValue([
    {
      ID: 77,
      Date: '2026-09-04',
      Payee: 'SimpleFIN In',
      Memo: 'Transfer in',
      Category: 'Uncategorized',
      AmountNative: 50_000,
      Cleared: true,
    },
  ]);
  mocks.executeSpaceMutation.mockResolvedValue(undefined);
});

describe('useTransferConversion', () => {
  it('opens the unified dialog even for uncategorized rows and links both existing transactions', async () => {
    const user = userEvent.setup();
    const onSuccess = vi.fn();
    render(<Harness onSuccess={onSuccess} />);

    await user.click(screen.getByRole('button', { name: 'Convert 41 to Savings' }));

    await waitFor(() => {
      expect(screen.getByRole('option', { name: /SimpleFIN In/ })).toHaveAttribute(
        'aria-selected',
        'true'
      );
    });

    await user.click(screen.getByRole('button', { name: 'Link transfer' }));

    await waitFor(() => {
      expect(mocks.executeSpaceMutation).toHaveBeenCalledTimes(3);
    });
    expect(mocks.executeSpaceMutation.mock.calls[0][1]).toMatchObject({
      op: 'transactions.delete',
      payload: { id: 41 },
    });
    expect(mocks.executeSpaceMutation.mock.calls[1][1]).toMatchObject({
      op: 'transactions.delete',
      payload: { id: 77 },
    });
    expect(mocks.executeSpaceMutation.mock.calls[2][1]).toMatchObject({
      op: 'transactions.addTransfer',
      payload: {
        budgetId: 1,
        source: {
          id: 41,
          accountId: 1,
          outflow: 50_000,
          importIdentities: [{ operationId: 'op-41' }],
        },
        destination: {
          id: 77,
          accountId: 2,
          inflow: 50_000,
          date: '2026-09-04',
          importIdentities: [{ operationId: 'op-77' }],
        },
      },
    });
    expect(onSuccess).toHaveBeenCalledOnce();
    expect(mocks.toastSuccess).toHaveBeenCalled();
  });

  it('creates a new leg when no existing match is chosen', async () => {
    const user = userEvent.setup();
    mocks.findTransferLinkCandidates.mockReturnValue([]);
    render(<Harness />);

    await user.click(screen.getByRole('button', { name: 'Convert 41 to Savings' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Convert to transfer' })).toBeEnabled();
    });

    await user.click(screen.getByRole('button', { name: 'Convert to transfer' }));

    await waitFor(() => {
      expect(mocks.executeSpaceMutation).toHaveBeenCalledTimes(2);
    });
    expect(mocks.executeSpaceMutation.mock.calls[0][1]).toMatchObject({
      op: 'transactions.delete',
      payload: { id: 41 },
    });
    expect(mocks.executeSpaceMutation.mock.calls[1][1]).toMatchObject({
      op: 'transactions.addTransfer',
      payload: {
        source: { id: 41, accountId: 1, outflow: 50_000 },
        destination: { accountId: 2, inflow: 50_000, cleared: false },
      },
    });
    expect(
      (mocks.executeSpaceMutation.mock.calls[1][1].payload as { destination: { id?: number } })
        .destination.id
    ).toBeUndefined();
  });

  it('supports requestLinkPair to pre-select an explicit second transaction even if outside default list', async () => {
    const user = userEvent.setup();
    mocks.findTransferLinkCandidates.mockReturnValue([]);
    const onSuccess = vi.fn();
    render(<Harness onSuccess={onSuccess} />);

    await user.click(screen.getByRole('button', { name: 'Link 41 and 77' }));

    await waitFor(() => {
      expect(screen.getByRole('option', { name: /SimpleFIN In/ })).toHaveAttribute(
        'aria-selected',
        'true'
      );
    });

    await user.click(screen.getByRole('button', { name: 'Link transfer' }));
    await waitFor(() => {
      expect(onSuccess).toHaveBeenCalledOnce();
    });
    expect(mocks.executeSpaceMutation).toHaveBeenCalledTimes(3);
  });

  it('blocks requestLinkPair with a toast if the second transaction has a warranty link', async () => {
    const user = userEvent.setup();
    mocks.getTransactionLinks.mockImplementation(async (id: number) =>
      id === 77 ? { ...NO_LINKS, warranty: true } : NO_LINKS
    );
    render(<Harness />);

    await user.click(screen.getByRole('button', { name: 'Link 41 and 77' }));

    await waitFor(() => {
      expect(mocks.toastError).toHaveBeenCalledWith(
        "Couldn't link transactions",
        expect.objectContaining({ description: expect.stringMatching(/warranty/i) })
      );
    });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

describe('converting a transfer back', () => {
  const linked = [41, 77].map((id) => ({
    ...storedById[id],
    ID: id,
    TransferID: 'tr-9',
    CategoryID: 9,
    Memo: 'Checking → Savings: Rent',
  }));
  const linkedRows = rows.map((row) => ({ ...row, TransferID: 'tr-9' }));

  function UnlinkHarness() {
    const conversion = useTransferConversion({
      rows: linkedRows as unknown as GetTransactionsByAccountRow[],
      accounts,
    });
    return (
      <button type="button" onClick={() => void conversion.requestUnlink(41)}>
        Unlink 41
      </button>
    );
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.executeSpaceMutation.mockResolvedValue(undefined);
    mocks.getTransactionByID.mockImplementation((id: number) =>
      linked.find((leg) => leg.ID === id)
    );
    mocks.getTransactionsByTransferID.mockResolvedValue(linked);
    mocks.getTransactionLinks.mockResolvedValue(NO_LINKS);
  });

  it('keeps both sides as regular transactions: nothing is deleted', async () => {
    const user = userEvent.setup();
    render(<UnlinkHarness />);
    await user.click(screen.getByRole('button', { name: 'Unlink 41' }));

    await waitFor(() => expect(mocks.executeSpaceMutation).toHaveBeenCalledTimes(3));
    const calls = mocks.executeSpaceMutation.mock.calls.map(
      ([, spec]) => spec as { op: string; payload: Record<string, unknown> }
    );
    expect(calls[0]).toMatchObject({
      op: 'transactions.deleteTransfer',
      payload: { transferId: 'tr-9' },
    });
    // The side it was asked on, then the other side: same IDs, bank amounts and import identities.
    expect(calls[1]).toMatchObject({
      op: 'transactions.add',
      payload: {
        id: 41,
        accountId: 1,
        outflow: 50_000,
        inflow: 0,
        date: '2026-09-02',
        categoryId: 0,
        memo: 'Rent',
        importIdentities: [{ operationId: 'op-41' }],
      },
    });
    expect(calls[2]).toMatchObject({
      op: 'transactions.add',
      payload: {
        id: 77,
        accountId: 2,
        outflow: 0,
        inflow: 50_000,
        date: '2026-09-04',
        categoryId: 0,
        memo: 'Rent',
        importIdentities: [{ operationId: 'op-77' }],
      },
    });
    expect(calls[1].payload).not.toHaveProperty('transferId');
    expect(calls[2].payload).not.toHaveProperty('transferId');
    expect(mocks.toastSuccess).toHaveBeenCalledWith('Both sides are regular transactions now', {
      description: 'Nothing was deleted. The other side stays in Savings.',
    });
  });

  it('refuses a transfer with a reconciled side and changes nothing', async () => {
    mocks.getTransactionsByTransferID.mockResolvedValue(
      linked.map((leg) => (leg.ID === 77 ? { ...leg, Reconciled: true } : leg))
    );
    const user = userEvent.setup();
    render(<UnlinkHarness />);
    await user.click(screen.getByRole('button', { name: 'Unlink 41' }));

    await waitFor(() => expect(mocks.toastError).toHaveBeenCalled());
    expect(mocks.executeSpaceMutation).not.toHaveBeenCalled();
  });
});
