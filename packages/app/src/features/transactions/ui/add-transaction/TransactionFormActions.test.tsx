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
