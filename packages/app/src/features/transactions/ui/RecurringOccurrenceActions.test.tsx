import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { RecurringIndicator, RecurringOccurrenceActions } from './RecurringOccurrenceActions';

// Radix tooltips measure their trigger with ResizeObserver, which jsdom lacks.
class ResizeObserverMock {
  observe() {}

  unobserve() {}

  disconnect() {}
}

beforeAll(() => {
  Object.defineProperty(globalThis, 'ResizeObserver', {
    configurable: true,
    value: ResizeObserverMock,
  });
});

const markReady = vi.fn();
const skip = vi.fn();
const mockTemplates = [
  {
    id: 42,
    schedule: { startDate: '2026-01-01', intervalUnit: 'month', intervalCount: 1 },
  },
];
vi.mock('@entities/recurring/api/useRecurringTransactions', () => ({
  useMarkRecurringOccurrenceReady: () => ({ mutate: markReady, isPending: false }),
  useSkipRecurringOccurrence: () => ({ mutate: skip, isPending: false }),
  useRecurringTemplates: () => ({ data: mockTemplates }),
}));
vi.mock('@shared/store/useUiStore', () => ({
  useUiStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({ selectedBudget: { ID: 1 } }),
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

afterEach(() => {
  cleanup();
  markReady.mockReset();
  skip.mockReset();
});

describe('RecurringOccurrenceActions', () => {
  it('marks the occurrence ready or skips it', async () => {
    const user = userEvent.setup();
    render(<RecurringOccurrenceActions occurrenceId={12} />);

    await user.click(screen.getByRole('button', { name: 'Mark ready' }));
    expect(markReady).toHaveBeenCalledWith({ occurrenceId: 12 }, expect.any(Object));

    await user.click(screen.getByRole('button', { name: 'Skip this time' }));
    expect(skip).toHaveBeenCalledWith({ id: 12 }, expect.any(Object));
  });

  it('posts dated today with Post now, offered only when the due date is not today', async () => {
    const user = userEvent.setup();
    const today = new Date().toLocaleDateString('en-CA');
    const { rerender } = render(<RecurringOccurrenceActions occurrenceId={12} dueDate={today} />);
    expect(screen.queryByRole('button', { name: 'Post now' })).not.toBeInTheDocument();

    rerender(<RecurringOccurrenceActions occurrenceId={12} dueDate="2999-01-01" />);
    await user.click(screen.getByRole('button', { name: 'Post now' }));
    expect(markReady).toHaveBeenCalledWith(
      { occurrenceId: 12, transactionDate: today },
      expect.any(Object)
    );
  });

  it('shows the recurrence cadence in a tooltip when hovering over RecurringIndicator', async () => {
    const user = userEvent.setup();
    render(<RecurringIndicator recurringTransactionId={42} budgetId={1} />);

    const indicator = screen.getByRole('img', { name: /Recurring transaction · Monthly/ });
    await user.hover(indicator);

    expect(await screen.findByRole('tooltip')).toHaveTextContent('Monthly');
  });
});
