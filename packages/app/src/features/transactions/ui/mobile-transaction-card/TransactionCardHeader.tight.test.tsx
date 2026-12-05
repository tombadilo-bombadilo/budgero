import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { GetTransactionsByAccountRow } from '@budgero/core/browser';
import { RegisterDisplayProvider } from '@shared/contexts/RegisterDisplayContext';
import { TransactionCardHeader } from './TransactionCardHeader';

vi.mock('@features/transactions/ui/StatusIndicatorPopover', () => ({
  StatusIndicatorPopover: () => null,
}));
vi.mock('@features/transactions/ui/ClearedToggle', () => ({
  ClearedToggle: () => null,
}));
vi.mock('@features/transactions/ui/TransactionLabelBadge', () => ({
  TransactionLabelBadge: () => null,
}));
vi.mock('@features/transactions/ui/TransactionSelectionCheckbox', () => ({
  TransactionSelectionCheckbox: () => <input type="checkbox" aria-label="select" />,
}));

const transaction = {
  ID: 42,
  Date: '2026-03-05',
  Payee: 'Very long grocery store payee that should wrap on tight rows',
  Memo: '',
  Category: 'Groceries',
  Cleared: true,
  Reconciled: false,
  InflowConverted: 0,
  OutflowConverted: 12_340,
} as unknown as GetTransactionsByAccountRow;

const localizer = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'EUR',
});

function renderHeader(tight: boolean) {
  return render(
    <RegisterDisplayProvider
      value={{ compactRows: false, sameDayOrder: 'newest', showTime: false }}
    >
      <TransactionCardHeader
        transaction={transaction}
        isSelected={false}
        accountLocalizer={localizer}
        onSelectionChange={() => {}}
        tight={tight}
      />
    </RegisterDisplayProvider>
  );
}

describe('TransactionCardHeader layout modes', () => {
  it('keeps the calendar date line when tight is off', () => {
    renderHeader(false);
    expect(screen.getByText(/Mar|03|5/i)).toBeVisible();
    expect(screen.getByText('Groceries')).toBeVisible();
  });

  it('shows a wrapping payee line without truncate when tight', () => {
    const { container } = renderHeader(true);
    const payee = screen.getByText(/Very long grocery store payee/);
    expect(payee).toBeVisible();
    expect(payee.className).toContain('break-words');
    expect(payee.className).not.toContain('truncate');
    // Date lives in the sticky day header, not the row.
    expect(container.querySelector('svg.lucide-calendar')).toBeNull();
  });
});
