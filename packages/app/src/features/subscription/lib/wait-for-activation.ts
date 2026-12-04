import { subscriptionApi } from '@shared/api/api-client';

const PAID_STATUSES = new Set(['active', 'lifetime']);

/**
 * Polls the subscription status until it is paid (the provider's webhook
 * usually lands within seconds of payment). Resolves true once active, false
 * after the timeout.
 */
export async function waitForActiveSubscription({
  intervalMs = 2000,
  attempts = 30,
}: { intervalMs?: number; attempts?: number } = {}): Promise<boolean> {
  for (let i = 0; i < attempts; i++) {
    try {
      const status = await subscriptionApi.getStatus();
      if (PAID_STATUSES.has(status.subscription_status)) return true;
    } catch {
      // A transient error shouldn't stop the wait.
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  return false;
}
