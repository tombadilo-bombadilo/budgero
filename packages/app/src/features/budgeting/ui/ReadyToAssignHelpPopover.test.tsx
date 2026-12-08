import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { ReadyToAssignHelpPopover } from './ReadyToAssignHelpPopover';

const mock = vi.hoisted(() => ({ breakdown: null as Record<string, unknown> | null }));
vi.mock('@entities/budget/api/useMonthlyBudget', () => ({
  useReadyToAssignBreakdown: () => ({ data: mock.breakdown }),
}));

const base = {
  mode: 'monthly',
  month: '2026-12',
  income: 1_000_000,
  assignments: 100_000,
  futureAssignments: 0,
  offBudgetTransfers: 0,
  inBudgetTransfers: 0,
  debtInflows: 0,
  revaluations: 0,
  priorCashOverspend: 0,
  readyToAssign: 900_000,
};

async function open() {
  render(
    <MemoryRouter>
      <ReadyToAssignHelpPopover budgetId={1} month="2026-12" />
    </MemoryRouter>
  );
  await userEvent.click(screen.getByRole('button', { name: /what does ready to assign mean/i }));
}

describe('ReadyToAssignHelpPopover', () => {
  it('shows money assigned in later months as its own line (YNAB "Assigned in Future")', async () => {
    mock.breakdown = { ...base, futureAssignments: 900_000, readyToAssign: 0 };
    await open();
    expect(screen.getByText(/^− assigned in future months$/i)).toBeInTheDocument();
  });

  it('hides the line when nothing is assigned in later months', async () => {
    mock.breakdown = base;
    await open();
    expect(screen.queryByText(/^− assigned in future months$/i)).not.toBeInTheDocument();
  });
});
