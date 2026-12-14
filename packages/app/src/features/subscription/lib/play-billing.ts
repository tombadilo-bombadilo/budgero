/**
 * Subscriptions bought through Google Play in the Android app. Google shows
 * the price and takes the payment; the server checks the purchase token with
 * Google and gives access.
 */
import { t } from '@lingui/core/macro';
import { ApiError, subscriptionApi } from '@shared/api/api-client';
import { playBilling, type PlayPlan } from '@shared/lib/native/capacitor';

export interface PlanOffer {
  id: string;
  name: string;
  /** Hundredths of the currency unit. */
  price: number;
  price_formatted: string;
  /** ISO currency code; left out = US dollars (web plans). */
  currency?: string;
  interval: string;
  interval_count: number;
}

export interface PlayStore {
  productId: string;
  /** Budgero user, put on the purchase so the server knows whose it is. */
  accountId: string;
  plans: PlanOffer[];
}

export type PlayOutcome =
  | 'active'
  | 'pending'
  | 'canceled'
  /** Google Play cannot sell here (no Play store, or not signed in). */
  | 'unavailable'
  /** The phone's Google account pays for another Budgero account. */
  | 'other-account'
  /** The user already pays on the web; Google refunds the purchase. */
  | 'already-subscribed'
  /** Paid, but the server could not confirm it yet. */
  | 'unconfirmed'
  | 'failed';

const errorCode = (error: unknown) => (error as { code?: string } | null)?.code;

const PERIODS: Record<string, string> = { P1M: 'month', P1Y: 'year' };

/** Plans as the subscription page shows them; unknown billing periods are left out. */
export function toPlanOffers(plans: PlayPlan[]): PlanOffer[] {
  return plans.flatMap((plan) => {
    const interval = PERIODS[plan.period];
    if (!interval) return [];
    return {
      id: plan.id,
      name: interval === 'year' ? t`Yearly` : t`Monthly`,
      price: plan.priceMicros / 10_000,
      price_formatted: plan.priceFormatted,
      currency: plan.currency,
      interval,
      interval_count: 1,
    };
  });
}

/** An amount in the plan's currency, e.g. the yearly price per month. */
export function formatPlanAmount(amount: number, currency = 'USD'): string {
  return new Intl.NumberFormat(currency === 'USD' ? 'en-US' : undefined, {
    style: 'currency',
    currency,
  }).format(amount);
}

/** How much cheaper a yearly plan is than twelve months, in percent. */
export function yearlySavings(plans: PlanOffer[]): number {
  const monthly = plans.find((plan) => plan.interval === 'month');
  const yearly = plans.find((plan) => plan.interval === 'year');
  if (!monthly || !yearly || monthly.price <= 0) return 0;
  return Math.max(0, Math.round((1 - yearly.price / (monthly.price * 12)) * 100));
}

/** What Google Play sells to this user, or null when purchases are off. */
export async function loadPlayStore(): Promise<PlayStore | null> {
  const billing = playBilling();
  // App versions before Google Play purchases.
  if (!billing) return null;
  try {
    const config = await subscriptionApi.getGooglePlayConfig();
    const { plans } = await billing.getPlans({ productId: config.product_id });
    const offers = toPlanOffers(plans);
    if (offers.length === 0) return null;
    return { productId: config.product_id, accountId: config.account_id, plans: offers };
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    if (errorCode(error) === 'UNAVAILABLE') return null;
    throw error;
  }
}

/** Sends a purchase to the server, which checks it with Google. */
async function confirmPurchase(purchaseToken: string): Promise<PlayOutcome> {
  try {
    const { status } = await subscriptionApi.verifyGooglePlayPurchase(purchaseToken);
    return status === 'pending' ? 'pending' : 'active';
  } catch (error) {
    if (error instanceof ApiError && error.status === 403) return 'other-account';
    if (error instanceof ApiError && error.status === 409) return 'already-subscribed';
    return 'unconfirmed';
  }
}

async function ownedPurchases(store: PlayStore) {
  const billing = playBilling();
  if (!billing) return [];
  const { purchases } = await billing.getPurchases();
  return purchases.filter((purchase) => purchase.productIds.includes(store.productId));
}

/**
 * Activates a subscription this phone's Google account already has: the app
 * was closed during a purchase, or the server missed it. Returns null when
 * there is nothing to restore.
 */
export async function restorePurchases(store: PlayStore): Promise<PlayOutcome | null> {
  let outcome: PlayOutcome | null = null;
  for (const purchase of await ownedPurchases(store)) {
    outcome = purchase.pending ? 'pending' : await confirmPurchase(purchase.purchaseToken);
    if (outcome === 'active') break;
  }
  return outcome;
}

/**
 * Opens Google's purchase sheet for a plan. `currentToken` is the running
 * Google Play subscription when the user changes plan.
 */
export async function purchasePlan(
  store: PlayStore,
  planId: string,
  currentToken?: string
): Promise<PlayOutcome> {
  const billing = playBilling();
  if (!billing) return 'unavailable';
  try {
    if (currentToken) {
      const owned = await ownedPurchases(store);
      if (!owned.some((purchase) => purchase.purchaseToken === currentToken)) {
        return 'other-account';
      }
    }
    const purchase = await billing.purchase({
      productId: store.productId,
      planId,
      accountId: store.accountId,
      ...(currentToken ? { oldPurchaseToken: currentToken } : {}),
    });
    return purchase.pending ? 'pending' : await confirmPurchase(purchase.purchaseToken);
  } catch (error) {
    switch (errorCode(error)) {
      case 'CANCELED':
        return 'canceled';
      case 'UNAVAILABLE':
        return 'unavailable';
      case 'ALREADY_OWNED':
        return (await restorePurchases(store).catch(() => null)) ?? 'failed';
    }
    return 'failed';
  }
}
