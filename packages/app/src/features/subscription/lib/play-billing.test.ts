import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, subscriptionApi } from '@shared/api/api-client';
import {
  formatPlanAmount,
  loadPlayStore,
  purchasePlan,
  restorePurchases,
  toPlanOffers,
  yearlySavings,
  type PlayStore,
} from './play-billing';

const playPlans = [
  {
    id: 'monthly',
    priceMicros: 4_000_000,
    currency: 'USD',
    priceFormatted: '$4.00',
    period: 'P1M',
  },
  {
    id: 'yearly',
    priceMicros: 35_000_000,
    currency: 'USD',
    priceFormatted: '$35.00',
    period: 'P1Y',
  },
];
const store: PlayStore = {
  productId: 'budgero_cloud',
  accountId: 'user_1',
  plans: toPlanOffers(playPlans),
};
const bought = { purchaseToken: 'tok', pending: false, productIds: ['budgero_cloud'] };
const rejected = (code: string) => Object.assign(new Error(code), { code });

const billing = {
  getPlans: vi.fn(),
  purchase: vi.fn(),
  getPurchases: vi.fn(),
  openSubscriptions: vi.fn(),
};
const config = vi.spyOn(subscriptionApi, 'getGooglePlayConfig');
const verify = vi.spyOn(subscriptionApi, 'verifyGooglePlayPurchase');

function shell(plugins: object = { PlayBilling: billing }) {
  vi.stubGlobal('Capacitor', { isNativePlatform: () => true, Plugins: plugins });
}

beforeEach(() => {
  vi.resetAllMocks();
  shell();
  config.mockResolvedValue({ product_id: 'budgero_cloud', account_id: 'user_1' });
  verify.mockResolvedValue({ status: 'active' });
  billing.getPlans.mockResolvedValue({ plans: playPlans });
  billing.getPurchases.mockResolvedValue({ purchases: [] });
  billing.purchase.mockResolvedValue(bought);
});
afterEach(() => vi.unstubAllGlobals());

describe('plans from Google Play', () => {
  it('keeps the price Google shows and leaves out unknown periods', () => {
    const plans = toPlanOffers([...playPlans, { ...playPlans[0], id: 'weekly', period: 'P1W' }]);
    expect(plans.map((p) => [p.id, p.interval, p.price, p.price_formatted])).toEqual([
      ['monthly', 'month', 400, '$4.00'],
      ['yearly', 'year', 3500, '$35.00'],
    ]);
    expect(yearlySavings(plans)).toBe(27);
    expect(yearlySavings([])).toBe(0);
    expect(formatPlanAmount(35 / 12)).toBe('$2.92');
  });

  it('sells nothing in old app versions, when the server has it off, or without Play', async () => {
    shell({});
    expect(await loadPlayStore()).toBeNull();
    shell();
    config.mockRejectedValueOnce(new ApiError('off', 404));
    expect(await loadPlayStore()).toBeNull();
    billing.getPlans.mockRejectedValueOnce(rejected('UNAVAILABLE'));
    expect(await loadPlayStore()).toBeNull();
    expect(await loadPlayStore()).toEqual(store);
  });

  it('reports a server error instead of hiding the plans', async () => {
    config.mockRejectedValueOnce(new ApiError('boom', 500));
    await expect(loadPlayStore()).rejects.toThrow('boom');
  });
});

describe('buying a plan', () => {
  it('puts the Budgero account on the purchase and confirms it with the server', async () => {
    expect(await purchasePlan(store, 'yearly')).toBe('active');
    expect(billing.purchase).toHaveBeenCalledWith({
      productId: 'budgero_cloud',
      planId: 'yearly',
      accountId: 'user_1',
    });
    expect(verify).toHaveBeenCalledWith('tok');
  });

  it.each([
    ['CANCELED', 'canceled'],
    ['UNAVAILABLE', 'unavailable'],
    ['FAILED', 'failed'],
    ['ALREADY_OWNED', 'failed'],
  ])('%s ends as %s without asking the server', async (code, outcome) => {
    billing.purchase.mockRejectedValue(rejected(code));
    expect(await purchasePlan(store, 'yearly')).toBe(outcome);
    expect(verify).not.toHaveBeenCalled();
  });

  it.each([
    [403, 'other-account'],
    [409, 'already-subscribed'],
    [502, 'unconfirmed'],
  ])('server answer %d becomes %s', async (status, outcome) => {
    verify.mockRejectedValue(new ApiError('no', status));
    expect(await purchasePlan(store, 'yearly')).toBe(outcome);
  });

  it('does not confirm a payment that is still pending', async () => {
    billing.purchase.mockResolvedValue({ ...bought, pending: true });
    expect(await purchasePlan(store, 'yearly')).toBe('pending');
    expect(verify).not.toHaveBeenCalled();
  });

  it('activates the subscription the phone already has', async () => {
    billing.purchase.mockRejectedValue(rejected('ALREADY_OWNED'));
    billing.getPurchases.mockResolvedValue({ purchases: [bought] });
    expect(await purchasePlan(store, 'yearly')).toBe('active');
  });
});

describe('changing plan', () => {
  it('replaces the running subscription', async () => {
    billing.getPurchases.mockResolvedValue({ purchases: [bought] });
    billing.purchase.mockResolvedValue({ ...bought, purchaseToken: 'new' });
    expect(await purchasePlan(store, 'yearly', 'tok')).toBe('active');
    expect(billing.purchase.mock.calls[0][0]).toMatchObject({ oldPurchaseToken: 'tok' });
    expect(verify).toHaveBeenCalledWith('new');
  });

  it('never opens a second purchase when another Google account pays', async () => {
    expect(await purchasePlan(store, 'yearly', 'tok')).toBe('other-account');
    expect(billing.purchase).not.toHaveBeenCalled();
  });
});

describe('restoring', () => {
  it('ignores other products and reports nothing to restore', async () => {
    billing.getPurchases.mockResolvedValue({ purchases: [{ ...bought, productIds: ['x'] }] });
    expect(await restorePurchases(store)).toBeNull();
    expect(verify).not.toHaveBeenCalled();
  });
});
