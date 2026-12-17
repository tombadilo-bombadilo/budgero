import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Dialog, DialogContent, DialogTitle } from '@shared/ui/dialog';
import { TransactionFormActions } from './TransactionFormActions';

afterEach(cleanup);

function renderActions(props: Partial<React.ComponentProps<typeof TransactionFormActions>>) {
  render(
    <Dialog open>
      <DialogContent aria-describedby={undefined}>
        <DialogTitle>t</DialogTitle>
        <TransactionFormActions
          onCancel={vi.fn()}
          onQuickAdd={vi.fn()}
          isCalculatingTransfer={false}
          isTransfer={false}
          isInflow={false}
          isOutflow
          {...props}
        />
      </DialogContent>
    </Dialog>
  );
  return screen.getByTestId('add-transaction-submit');
}

describe('TransactionFormActions submit colour', () => {
  it('shows a new expense in the expense colour', () => {
    expect(renderActions({}).className).toContain('bg-destructive');
  });

  it('keeps the normal colour when saving a recurring expense', () => {
    for (const recurringMode of ['create', 'edit'] as const) {
      const button = renderActions({ recurringMode });
      expect(button.className).not.toContain('bg-destructive');
      expect(button.className).not.toContain('bg-success');
      cleanup();
    }
  });
});

describe('TransactionFormActions dismissal', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('keeps Cancel accessible without a visible button row on a phone', () => {
    vi.stubGlobal('innerWidth', 390);
    const onCancel = vi.fn();
    renderActions({ onCancel });
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    expect(cancel.parentElement).toHaveClass('sr-only', 'focus-within:not-sr-only');
    cancel.click();
    expect(onCancel).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: 'Quick Add' })).toBeVisible();
  });

  it('keeps the Cancel row on desktop', () => {
    vi.stubGlobal('innerWidth', 1200);
    renderActions({});
    expect(screen.getByRole('button', { name: 'Cancel' }).parentElement).not.toHaveClass('sr-only');
  });
});
