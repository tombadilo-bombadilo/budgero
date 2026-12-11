import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { Account } from '@budgero/core/browser';
import type { RankedTransferLinkCandidate } from '@features/transactions/lib/transfer-conversion';
import {
  ConvertToTransferDialog,
  type TargetAccountData,
  type TransferConversionSource,
} from './ConvertToTransferDialog';

// The note looks up market rates (its own tests cover that); here only its inputs matter.
vi.mock('@entities/currency/ui/ExchangeDifferenceNote', () => ({
  ExchangeDifferenceNote: (props: {
    sentAmount: number;
    receivedAmount: number;
    sourceCurrency: string;
    destinationCurrency: string;
    readyToAssign?: string;
  }) => (
    <div data-testid="exchange-difference-note">
      {`${props.sentAmount} ${props.sourceCurrency} > ${props.receivedAmount} ${props.destinationCurrency}${props.readyToAssign ? ` rta:${props.readyToAssign}` : ''}`}
    </div>
  ),
}));

beforeAll(() => {
  class ResizeObserverStub {
    observe() {}

    unobserve() {}

    disconnect() {}
  }
  vi.stubGlobal('ResizeObserver', ResizeObserverStub);
  Element.prototype.scrollIntoView = () => {};
  // Radix Select uses pointer capture APIs not implemented in jsdom.
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
});

const account = (id: number, name: string, extra: Partial<Account> = {}) =>
  ({ ID: id, Name: name, Currency: 'USD', OnBudget: true, Archived: false, ...extra }) as Account;

const checking = account(1, 'Checking');
const savings = account(2, 'Savings');
const euro = account(3, 'Euro Account', { Currency: 'EUR' });

const baseSource: TransferConversionSource = {
  transaction: {
    ID: 41,
    BudgetID: 1,
    AccountID: 1,
    Date: '2026-09-02',
    Memo: 'Monthly transfer',
    CategoryID: 5,
    OutflowNative: 120_000,
    OutflowConverted: 120_000,
    InflowNative: 0,
    InflowConverted: 0,
  },
  ownAccount: checking,
  flow: { isOutflow: true, amount: 120_000 },
  payee: 'SimpleFIN Debit',
  categoryName: 'Groceries',
};

const candidate = (
  id: number,
  overrides: Partial<RankedTransferLinkCandidate> = {}
): RankedTransferLinkCandidate => ({
  ID: id,
  Date: '2026-09-03',
  Payee: `Candidate ${id}`,
  Memo: '',
  Category: 'Uncategorized',
  AmountNative: 120_000,
  Cleared: true,
  isSuggested: true,
  dayDistance: 1,
  ...overrides,
});

describe('ConvertToTransferDialog', () => {
  it('defaults to linking the top suggested match and submits link choice', async () => {
    const user = userEvent.setup();
    const loadTargetData = vi.fn<
      (targetAccount: Account, search: string) => Promise<TargetAccountData>
    >(async () => ({
      counterpartAmount: 120_000,
      candidates: [
        candidate(77, { Payee: 'Bank Transfer In', isSuggested: true }),
        candidate(78, { Payee: 'Older Transfer In', Date: '2026-08-10', isSuggested: false }),
      ],
    }));
    const onConfirm = vi.fn(async () => true);
    const onOpenChange = vi.fn();

    render(
      <ConvertToTransferDialog
        open
        onOpenChange={onOpenChange}
        source={baseSource}
        accounts={[checking, savings, euro]}
        initialTargetAccountId={2}
        initialCandidate={null}
        loadTargetData={loadTargetData}
        onConfirm={onConfirm}
        isSubmitting={false}
      />
    );

    await waitFor(() => {
      expect(screen.getByRole('option', { name: /Bank Transfer In/ })).toHaveAttribute(
        'aria-selected',
        'true'
      );
    });
    expect(screen.getByText(/replaces the category \(Groceries\) with Transfers/i)).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Link transfer' }));

    expect(onConfirm).toHaveBeenCalledWith({
      mode: 'link',
      targetAccount: savings,
      candidateId: 77,
      candidateCategory: 'Uncategorized',
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('defaults to creating a new leg when no match is suggested, and lets user switch to pick an existing row', async () => {
    const user = userEvent.setup();
    const loadTargetData = vi.fn<
      (targetAccount: Account, search: string) => Promise<TargetAccountData>
    >(async (_target, search) => ({
      counterpartAmount: 120_000,
      candidates: [
        candidate(88, {
          Payee: 'Delayed SimpleFIN Deposit',
          Date: '2026-09-20',
          isSuggested: false,
          dayDistance: 18,
        }),
      ].filter((c) => !search || c.Payee.toLowerCase().includes(search.toLowerCase())),
    }));
    const onConfirm = vi.fn(async () => true);

    render(
      <ConvertToTransferDialog
        open
        onOpenChange={vi.fn()}
        source={baseSource}
        accounts={[checking, savings]}
        initialTargetAccountId={2}
        initialCandidate={null}
        loadTargetData={loadTargetData}
        onConfirm={onConfirm}
        isSubmitting={false}
      />
    );

    // Defaults to "Create a new transaction" because the only candidate is outside the suggested window.
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Convert to transfer' })).toBeEnabled();
    });
    expect(screen.getByText('1 available')).toBeInTheDocument();

    // User switches to "Link an existing transaction" and searches.
    await user.click(screen.getByLabelText(/Link an existing transaction/i));
    const searchInput = await screen.findByRole('searchbox');
    await user.type(searchInput, 'Delayed');

    await waitFor(() => {
      expect(loadTargetData).toHaveBeenLastCalledWith(savings, 'Delayed');
    });

    await user.click(screen.getByRole('option', { name: /Delayed SimpleFIN Deposit/ }));
    await user.click(screen.getByRole('button', { name: 'Link transfer' }));

    expect(onConfirm).toHaveBeenCalledWith({
      mode: 'link',
      targetAccount: savings,
      candidateId: 88,
      candidateCategory: 'Uncategorized',
    });
  });

  it('submits create choice when user chooses to create a new leg even if a match exists', async () => {
    const user = userEvent.setup();
    const loadTargetData = vi.fn<
      (targetAccount: Account, search: string) => Promise<TargetAccountData>
    >(async () => ({
      counterpartAmount: 120_000,
      candidates: [candidate(77, { Payee: 'Bank Transfer In', isSuggested: true })],
    }));
    const onConfirm = vi.fn(async () => true);

    render(
      <ConvertToTransferDialog
        open
        onOpenChange={vi.fn()}
        source={baseSource}
        accounts={[checking, savings]}
        initialTargetAccountId={2}
        initialCandidate={null}
        loadTargetData={loadTargetData}
        onConfirm={onConfirm}
        isSubmitting={false}
      />
    );

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Link transfer' })).toBeEnabled();
    });

    await user.click(screen.getByLabelText(/Create a new transaction/i));
    await user.click(screen.getByRole('button', { name: 'Convert to transfer' }));

    expect(onConfirm).toHaveBeenCalledWith({
      mode: 'create',
      targetAccount: savings,
      counterpartAmount: 120_000,
    });
  });

  it('allows linking cross-currency transactions when no exchange rate is available and shows implied rate', async () => {
    const user = userEvent.setup();
    const loadTargetData = vi.fn<
      (targetAccount: Account, search: string) => Promise<TargetAccountData>
    >(async () => ({
      counterpartAmount: null,
      candidates: [
        candidate(99, {
          Payee: 'EUR Arrival',
          AmountNative: 108_000,
          isSuggested: false,
          dayDistance: 1,
        }),
      ],
    }));
    const onConfirm = vi.fn(async () => true);

    render(
      <ConvertToTransferDialog
        open
        onOpenChange={vi.fn()}
        source={baseSource}
        accounts={[checking, euro]}
        initialTargetAccountId={3}
        initialCandidate={null}
        loadTargetData={loadTargetData}
        onConfirm={onConfirm}
        isSubmitting={false}
      />
    );

    // Defaults to link when rate is unavailable and a candidate exists.
    await waitFor(() => {
      expect(screen.getByRole('option', { name: /EUR Arrival/ })).toHaveAttribute(
        'aria-selected',
        'true'
      );
    });
    expect(screen.getByText(/Implied rate: 1 USD = 0\.9\d* EUR/)).toBeInTheDocument();
    // The two bank amounts go to the exchange difference note.
    expect(screen.getByTestId('exchange-difference-note')).toHaveTextContent(/^\d+ USD > \d+ EUR/);
    expect(screen.getByText(/Exchange rate unavailable between USD and EUR/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Link transfer' }));
    expect(onConfirm).toHaveBeenCalledWith({
      mode: 'link',
      targetAccount: euro,
      candidateId: 99,
      candidateCategory: 'Uncategorized',
    });
  });
});
