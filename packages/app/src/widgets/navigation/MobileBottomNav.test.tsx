import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter, MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
  AddTransactionForm: (props: { selectedAccountId?: number }) => (
    <output data-testid="form-account">{props.selectedAccountId}</output>
  ),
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

describe('MobileBottomNav account search', () => {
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

describe('phone navigation with browser history', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    window.history.replaceState(null, '', '/');
  });

  it('does not send the browser back when selecting an account destination', async () => {
    vi.stubGlobal('innerWidth', 390);
    window.history.replaceState({ idx: 1 }, '', '/dashboard');
    const back = vi.spyOn(window.history, 'back');
    const user = userEvent.setup();
    render(
      <BrowserRouter>
        <LocationSpy />
        <MobileBottomNav />
      </BrowserRouter>
    );
    await user.click(screen.getByTestId('mobile-nav-accounts-button'));
    await user.click(await screen.findByTestId('mobile-nav-all-transactions'));
    await waitFor(() =>
      expect(screen.getByTestId('location-spy')).toHaveTextContent('/accounts/all')
    );
    expect(back).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe('/accounts/all');
    expect(screen.queryByTestId('mobile-nav-all-transactions')).toBeNull();

    // Back while a menu is open only dismisses it.
    await user.pointer({
      keys: '[TouchA]',
      target: screen.getByTestId('mobile-nav-trigger-budgeting'),
    });
    expect(await screen.findByText('Planning')).toBeVisible();
    window.history.back();
    await waitFor(() => expect(screen.queryByText('Planning')).toBeNull());
    expect(window.location.pathname).toBe('/accounts/all');

    // One more Back should reach the previous page without a duplicate menu entry.
    window.history.back();
    await waitFor(() => expect(screen.getByTestId('location-spy')).toHaveTextContent('/dashboard'));
  });
});

describe('MobileBottomNav add button', () => {
  it.each([
    ['/accounts/4', '4'],
    ['/dashboard', '1'],
  ])('on %s starts the form on account %s', async (path, account) => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={[path]}>
        <MobileBottomNav />
      </MemoryRouter>
    );
    await user.click(screen.getByTestId('mobile-add-transaction-button'));
    expect(await screen.findByTestId('form-account')).toHaveTextContent(account);
  });
});

describe('MobileBottomNav settings menu', () => {
  it('keeps one section open at a time', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={['/budgeting']}>
        <MobileBottomNav />
      </MemoryRouter>
    );
    await user.click(screen.getByText('Settings'));
    const connections = await screen.findByRole('button', { name: 'Connections' });
    expect(screen.getByText('Payees')).toBeVisible();

    await user.click(connections);
    expect(screen.getByText('Bank sync')).toBeVisible();
    await waitFor(() => expect(screen.queryByText('Payees')).toBeNull());

    await user.click(connections);
    await waitFor(() => expect(screen.queryByText('Bank sync')).toBeNull());
  });
});
