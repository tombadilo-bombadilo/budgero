import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import type { RecurringTransactionEditorSubmit } from '@features/recurring/ui/RecurringTransactionEditor';
import { useUiStore } from '@shared/store/useUiStore';
import { RecurringTransactionsSection } from './RecurringTransactionsSection';

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  update: vi.fn(),
  templates: [] as unknown[],
  submitValues: {} as Record<string, unknown>,
}));

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@shared/lib/analytics/track', () => ({ track: vi.fn() }));
vi.mock('@entities/recurring/api/useRecurringTransactions', () => ({
  useRecurringTemplates: () => ({ data: mocks.templates, isLoading: false }),
  useRecurringOccurrences: () => ({ data: [], isFetching: false }),
  useCreateRecurringTransaction: () => ({ mutateAsync: mocks.create, isPending: false }),
  useUpdateRecurringTransaction: () => ({ mutateAsync: mocks.update, isPending: false }),
  useDeleteRecurringTransaction: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useMarkRecurringOccurrenceReady: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useSkipRecurringOccurrence: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock('@entities/account/api/useAccounts', () => ({
  useAccounts: () => ({ data: [{ ID: 3, Name: 'Checking', Currency: 'USD' }] }),
}));
vi.mock('@entities/category/api/useCategories', () => ({
  useCategories: () => ({ data: [] }),
}));
vi.mock('@features/recurring/api/useRecurringNotifications', () => ({
  useRecurringNotifications: () => ({ permission: 'granted', requestPermission: vi.fn() }),
}));
vi.mock('./components', () => ({
  RecurringTemplateCard: ({ onEdit }: { onEdit: () => void }) => (
    <button type="button" onClick={onEdit}>
      card-edit
    </button>
  ),
}));
vi.mock('@features/recurring/ui/RecurringTransactionEditor', () => ({
  RecurringTransactionEditor: ({
    open,
    mode,
    onSubmit,
  }: {
    open: boolean;
    mode: string;
    onSubmit: (values: unknown) => Promise<void>;
  }) =>
    open ? (
      <div data-testid="editor" data-mode={mode}>
        <button type="button" onClick={() => void onSubmit(mocks.submitValues)}>
          editor-submit
        </button>
      </div>
    ) : null,
}));

const values = {
  accountId: 3,
  toAccountId: null,
  categoryId: 9,
  splits: null,
  name: 'Rent',
  memo: 'flat',
  amount: 120_000,
  direction: 'outflow',
  schedule: { startDate: '2026-09-01', intervalUnit: 'month', intervalCount: 1 },
  notifyDaysBefore: 2,
  active: true,
} as unknown as RecurringTransactionEditorSubmit;

const template = {
  id: 5,
  budgetId: 42,
  accountId: 3,
  name: 'Old rent',
  amount: 100_000,
  direction: 'outflow',
  active: true,
  schedule: values.schedule,
};

beforeEach(() => {
  mocks.create.mockReset().mockResolvedValue(undefined);
  mocks.update.mockReset().mockResolvedValue(undefined);
  mocks.templates = [];
  mocks.submitValues = { ...values };
  vi.mocked(toast.success).mockReset();
  vi.mocked(toast.error).mockReset();
  useUiStore.setState({ selectedBudget: { ID: 42, DisplayCurrency: 'USD' } as never });
});

async function submit(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'editor-submit' }));
}

describe('RecurringTransactionsSection editor submit', () => {
  it('creates a template and closes the editor', async () => {
    const user = userEvent.setup();
    render(<RecurringTransactionsSection />);
    await user.click(screen.getByRole('button', { name: 'New recurring transaction' }));
    expect(screen.getByTestId('editor')).toHaveAttribute('data-mode', 'create');
    await submit(user);
    expect(mocks.create).toHaveBeenCalledWith({ budgetId: 42, ...values });
    expect(toast.success).toHaveBeenCalledWith('Recurring transaction created', {
      description: 'We will remind you when it is almost due.',
    });
    await waitFor(() => expect(screen.queryByTestId('editor')).toBeNull());
  });

  it.each([
    [{ accountId: null }, 'Select an account'],
    [{ toAccountId: 3 }, 'Pick two different accounts for a transfer'],
    [{ categoryId: null }, 'Select a category'],
    [{ amount: 0 }, 'Enter a valid amount'],
  ])('refuses %o with "%s"', async (patch, message) => {
    mocks.submitValues = { ...values, ...patch };
    const user = userEvent.setup();
    render(<RecurringTransactionsSection />);
    await user.click(screen.getByRole('button', { name: 'New recurring transaction' }));
    await submit(user);
    expect(toast.error).toHaveBeenCalledWith(message);
    expect(mocks.create).not.toHaveBeenCalled();
    expect(screen.getByTestId('editor')).toBeInTheDocument();
  });

  it('updates an edited template', async () => {
    mocks.templates = [template];
    const user = userEvent.setup();
    render(<RecurringTransactionsSection />);
    await user.click(screen.getByRole('button', { name: 'card-edit' }));
    expect(screen.getByTestId('editor')).toHaveAttribute('data-mode', 'edit');
    await submit(user);
    expect(mocks.update).toHaveBeenCalledWith({ id: 5, budgetId: 42, patch: values });
    expect(mocks.create).not.toHaveBeenCalled();
    expect(toast.success).toHaveBeenCalledWith('Recurring transaction updated', {
      description: 'Your schedule has been refreshed.',
    });
    await waitFor(() => expect(screen.queryByTestId('editor')).toBeNull());
  });

  it('reports a failed save and keeps the editor open', async () => {
    mocks.create.mockRejectedValue(new Error('disk full'));
    const user = userEvent.setup();
    render(<RecurringTransactionsSection />);
    await user.click(screen.getByRole('button', { name: 'New recurring transaction' }));
    await submit(user);
    expect(toast.error).toHaveBeenCalledWith('Unable to save recurring transaction', {
      description: 'disk full',
    });
    expect(screen.getByTestId('editor')).toBeInTheDocument();
  });
});
