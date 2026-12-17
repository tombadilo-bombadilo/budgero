import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { subscriptionApi } from '@shared/api/api-client';

const user = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock('@entities/user/api/useAuth', () => ({
  useProfile: () => ({ data: user.current, isLoading: false }),
}));
vi.mock('@shared/hooks/useConnectivity', () => ({
  useConnectivity: () => ({ lastChecked: 1, apiReachable: true, clerkToken: true }),
}));

const { default: SubscriptionPage } = await import('./SubscriptionPage');

const nextYear = new Date(Date.now() + 300 * 86_400_000).toISOString();
const billing = {
  getPlans: vi.fn(async () => ({
    plans: [
      {
        id: 'monthly',
        priceMicros: 3_990_000,
        currency: 'EUR',
        priceFormatted: '€3.99',
        period: 'P1M',
      },
      {
        id: 'yearly',
        priceMicros: 34_990_000,
        currency: 'EUR',
        priceFormatted: '€34.99',
        period: 'P1Y',
      },
    ],
  })),
  purchase: vi.fn(async (_options: unknown) => ({
    purchaseToken: 'tok',
    pending: false,
    productIds: ['budgero_cloud'],
  })),
  getPurchases: vi.fn(async () => ({ purchases: [] as unknown[] })),
  openSubscriptions: vi.fn(async () => undefined),
};
const checkout = vi.spyOn(subscriptionApi, 'createCheckout');
const verify = vi.spyOn(subscriptionApi, 'verifyGooglePlayPurchase');

function show(account: Record<string, unknown>, inApp: boolean) {
  user.current = { id: 'user_1', email: 'a@example.com', created_at: nextYear, ...account };
  if (inApp) {
    vi.stubGlobal('Capacitor', {
      isNativePlatform: () => true,
      Plugins: { PlayBilling: billing },
    });
  }
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <SubscriptionPage />
    </QueryClientProvider>
  );
}

const trial = { subscription_status: 'trialing', trial_ends_at: nextYear };
const paid = (provider: string, status = 'active') => ({
  subscription_status: status,
  subscription_id: 'sub-or-token',
  subscription_ends_at: nextYear,
  current_period_end: nextYear,
  payment_provider: provider,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(subscriptionApi, 'getPlans').mockResolvedValue({
    provider: 'creem',
    plans: [
      {
        id: 'web_m',
        name: 'Monthly',
        description: '',
        price: 400,
        price_formatted: '$4.00',
        interval: 'month',
        interval_count: 1,
      },
      {
        id: 'web_y',
        name: 'Yearly',
        description: '',
        price: 3500,
        price_formatted: '$35.00',
        interval: 'year',
        interval_count: 1,
      },
    ],
  });
  vi.spyOn(subscriptionApi, 'getInvoices').mockResolvedValue({ invoices: [] });
  vi.spyOn(subscriptionApi, 'getDetails').mockResolvedValue({ subscription: null });
  vi.spyOn(subscriptionApi, 'getGooglePlayConfig').mockResolvedValue({
    product_id: 'budgero_cloud',
    account_id: 'user_1',
  });
  verify.mockResolvedValue({ status: 'active' });
});
afterEach(() => vi.unstubAllGlobals());

describe('subscription page in the Android app', () => {
  it('sells with Google prices and never starts the web checkout', async () => {
    show(trial, true);
    expect(await screen.findByText('€34.99')).toBeTruthy();
    expect(screen.queryByText('$35.00')).toBeNull();
    fireEvent.click(screen.getByText('Start yearly plan'));
    await waitFor(() => expect(verify).toHaveBeenCalledWith('tok'));
    expect(billing.purchase.mock.calls[0][0]).toMatchObject({
      planId: 'yearly',
      accountId: 'user_1',
    });
    expect(checkout).not.toHaveBeenCalled();
  });

  it('says so when purchases are not available', async () => {
    billing.getPlans.mockRejectedValueOnce(
      Object.assign(new Error('off'), { code: 'UNAVAILABLE' })
    );
    show(trial, true);
    expect(await screen.findByText(/not available in this version/)).toBeTruthy();
    expect(screen.queryByText('Start yearly plan')).toBeNull();
  });

  it('lets web subscribers cancel, without links to the web billing', async () => {
    show(paid('creem'), true);
    expect(await screen.findByText(/did not subscribe in this app/)).toBeTruthy();
    expect(screen.getByText('Cancel Subscription')).toBeTruthy();
    expect(screen.queryByText('Open billing portal')).toBeNull();
    expect(screen.queryByText('Change Plan')).toBeNull();
    expect(billing.getPurchases).not.toHaveBeenCalled();
  });

  it('sends Google Play subscribers to the Play store', async () => {
    show(paid('googleplay', 'cancelled'), true);
    fireEvent.click(await screen.findByText('Manage in Google Play'));
    await waitFor(() => expect(billing.openSubscriptions).toHaveBeenCalled());
    expect(screen.queryByText('Resume Subscription')).toBeNull();
    expect(screen.queryByText('sub-or-token')).toBeNull();
  });

  it('activates a purchase the server missed', async () => {
    billing.getPurchases.mockResolvedValueOnce({
      purchases: [{ purchaseToken: 'lost', pending: false, productIds: ['budgero_cloud'] }],
    });
    show({ subscription_status: 'expired' }, true);
    await waitFor(() => expect(verify).toHaveBeenCalledWith('lost'));
  });
});

describe('subscription page on the web', () => {
  it('keeps the web plans and checkout', async () => {
    checkout.mockResolvedValue({ provider: 'lemonsqueezy', url: 'https://pay.test' });
    vi.stubGlobal('open', vi.fn());
    show(trial, false);
    expect(await screen.findByText('$35.00')).toBeTruthy();
    fireEvent.click(screen.getByText('Start yearly plan'));
    await waitFor(() => expect(checkout).toHaveBeenCalledWith('web_y', undefined));
    expect(billing.getPlans).not.toHaveBeenCalled();
  });

  it('keeps portal, plan change and resume for web subscribers', async () => {
    const { unmount } = show(paid('creem'), false);
    expect(await screen.findByText('Change Plan')).toBeTruthy();
    expect(screen.getByText('Open billing portal')).toBeTruthy();
    unmount();
    show(paid('creem', 'cancelled'), false);
    expect(await screen.findByText('Resume Subscription')).toBeTruthy();
  });

  it('points Google Play subscribers to Google Play', async () => {
    vi.mocked(subscriptionApi.getPlans).mockResolvedValue({ provider: 'googleplay', plans: [] });
    show(paid('googleplay'), false);
    expect(await screen.findByText('Manage in Google Play')).toBeTruthy();
    expect(screen.queryByText('Open billing portal')).toBeNull();
    expect(screen.queryByText('Change Plan')).toBeNull();
  });
});
