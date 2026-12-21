import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountOrderCard } from './AccountOrderCard';

const account = (ID: number, Name: string, OnBudget = true) => ({
  ID,
  Name,
  OnBudget,
  Type: 'Checking',
  Currency: 'USD',
});
const accounts = vi.hoisted(() => ({ data: [] as unknown[] }));
const reorder = vi.hoisted(() => vi.fn());
vi.mock('@entities/account/api/useAccounts', () => ({
  useReorderAccounts: () => ({ mutateAsync: reorder }),
}));
vi.mock('@entities/account/api/useActiveAccounts', () => ({ useActiveAccounts: () => accounts }));
vi.mock('@shared/store/useUiStore', () => ({
  useUiStore: (selector: (state: unknown) => unknown) => selector({ selectedBudget: { ID: 4 } }),
}));
vi.mock('../model/useAccountShortList', () => ({
  useAccountShortList: () => ({ canEdit: false, pinnedIds: new Set() }),
}));
const toastError = vi.hoisted(() => vi.fn());
vi.mock('sonner', () => ({ toast: { error: toastError } }));

const names = (list = 0) =>
  within(screen.getAllByRole('list')[list])
    .getAllByRole('listitem')
    .map((row) => row.textContent);

beforeEach(() => {
  reorder.mockReset().mockResolvedValue(undefined);
  accounts.data = [
    account(1, '10 Cash'),
    account(2, 'wallet'),
    account(3, '2 Savings'),
    account(4, 'Zed', false),
    account(5, 'Alpha', false),
  ];
});

describe('AccountOrderCard', () => {
  it('sorts one list by name, numbers in number order', async () => {
    render(<AccountOrderCard />);
    await userEvent.click(screen.getAllByRole('button', { name: 'Sort by name' })[0]);
    expect(reorder).toHaveBeenCalledWith({ budgetId: 4, orderedAccountIds: [3, 1, 2] });
  });

  it('shows the new order while it is saved', async () => {
    reorder.mockReturnValue(new Promise(() => undefined));
    render(<AccountOrderCard />);
    await userEvent.click(screen.getByRole('button', { name: 'Move wallet up' }));
    expect(names()).toEqual(['wallet', '10 Cash', '2 Savings']);
    expect(names(1)).toEqual(['Zed', 'Alpha']);
    expect(reorder).toHaveBeenCalledWith({ budgetId: 4, orderedAccountIds: [2, 1, 3] });
  });

  it('goes back and says so when saving fails', async () => {
    reorder.mockRejectedValue(new Error('no'));
    render(<AccountOrderCard />);
    await userEvent.click(screen.getByRole('button', { name: 'Move wallet up' }));
    await waitFor(() => expect(names()).toEqual(['10 Cash', 'wallet', '2 Savings']));
    expect(toastError).toHaveBeenCalled();
  });

  it('has nothing to sort when the list is in order', () => {
    accounts.data = [account(1, 'A'), account(2, 'B')];
    render(<AccountOrderCard />);
    expect(screen.getByRole('button', { name: 'Sort by name' })).toBeDisabled();
  });
});
