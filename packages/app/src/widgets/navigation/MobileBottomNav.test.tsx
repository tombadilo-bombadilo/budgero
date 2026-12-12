import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MobileBottomNav } from './MobileBottomNav';

const MOCK_ACCOUNTS = Array.from({ length: 6 }, (_, i) => ({
  ID: i + 1,
  Name: `Checking ${i + 1}`,
  Type: 'Checking',
  Currency: 'USD',
  OnBudget: true,
  Archived: false,
}));

vi.mock('@entities/account/api/useAccounts', () => ({
  useAccounts: () => ({ data: MOCK_ACCOUNTS }),
}));
vi.mock('@entities/transaction/api/useUncategorizedTransactions', () => ({
  useUncategorizedTransactions: () => ({ data: { total: 0, byAccount: {} } }),
}));
vi.mock('@features/account-management/model/useAccountShortList', () => ({
  useAccountShortList: () => ({ pinnedIds: new Set<number>() }),
}));
vi.mock('@shared/runtime/runtime-provider', () => ({
  useActiveSpaceId: () => 'space-1',
}));
vi.mock('@shared/store/useUiStore', () => ({
  useUiStore: (selector: (state: { selectedBudget: { ID: number } }) => unknown) =>
    selector({ selectedBudget: { ID: 1 } }),
}));
vi.mock('@features/transactions/api/useAddTransactionHandler', () => ({
  useAddTransactionHandler: () => ({
    handleAddTransaction: vi.fn(),
    handleAddTransfer: vi.fn(),
  }),
}));
vi.mock('@features/transactions/ui/add-transaction', () => ({
  AddTransactionForm: () => null,
}));
vi.mock('@features/account-management/ui/AddAccountDialog', () => ({
  AddAccountDialog: () => null,
}));
vi.mock('@entities/user/api/useAuth', () => ({
  useLogout: () => ({ isPending: false, mutate: vi.fn() }),
}));

function LocationSpy() {
  const location = useLocation();
  return (
    <output data-testid="location-spy">
      {JSON.stringify({
        pathname: location.pathname,
        state: location.state,
        key: location.key,
      })}
    </output>
  );
}

describe('MobileBottomNav account search', () => {
  beforeEach(() => {
    window.matchMedia ??= vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
    }));
  });

  it('closes the menu and requests search focus when navigating from another route', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={['/accounts/1']}>
        <LocationSpy />
        <MobileBottomNav />
      </MemoryRouter>
    );

    await user.click(screen.getByTestId('mobile-nav-accounts-button'));
    const searchItem = await screen.findByTestId('mobile-nav-search-accounts');
    expect(searchItem).toHaveTextContent('Search all 6 accounts');

    await user.click(searchItem);

    await waitFor(() => {
      expect(screen.queryByTestId('mobile-nav-search-accounts')).toBeNull();
    });
    const loc = JSON.parse(screen.getByTestId('location-spy').textContent || '{}');
    expect(loc.pathname).toBe('/accounts');
    expect(loc.state).toEqual({ focusSearch: true });
  });

  it('still closes the menu and requests search focus when already on /accounts', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={['/accounts']}>
        <LocationSpy />
        <MobileBottomNav />
      </MemoryRouter>
    );

    const initialKey = JSON.parse(screen.getByTestId('location-spy').textContent || '{}').key;

    await user.click(screen.getByTestId('mobile-nav-accounts-button'));
    const searchItem = await screen.findByTestId('mobile-nav-search-accounts');
    await user.click(searchItem);

    await waitFor(() => {
      expect(screen.queryByTestId('mobile-nav-search-accounts')).toBeNull();
    });
    const loc = JSON.parse(screen.getByTestId('location-spy').textContent || '{}');
    expect(loc.pathname).toBe('/accounts');
    expect(loc.state).toEqual({ focusSearch: true });
    expect(loc.key).not.toBe(initialKey);
  });
});
