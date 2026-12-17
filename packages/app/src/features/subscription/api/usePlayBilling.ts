import { useEffect, useRef } from 'react';
import { useLingui } from '@lingui/react/macro';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { isNativeApp, openPlaySubscriptions } from '@shared/lib/native/capacitor';
import {
  loadPlayStore,
  purchasePlan,
  restorePurchases,
  type PlayOutcome,
} from '@features/subscription/lib/play-billing';

interface PlayUser {
  subscription_id?: string;
  subscription_status: string;
}

/** Google Play subscriptions in the Android app; does nothing on the web. */
export function usePlayBilling(user: PlayUser | null | undefined) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const inApp = isNativeApp();

  const storeQuery = useQuery({
    queryKey: ['play-store'],
    queryFn: loadPlayStore,
    enabled: inApp,
    staleTime: 1000 * 60 * 30,
  });
  const store = storeQuery.data ?? null;

  const refreshAccess = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ['profile'] }),
      queryClient.invalidateQueries({ queryKey: ['subscription'] }),
    ]);

  const report = (outcome: PlayOutcome) => {
    switch (outcome) {
      case 'canceled':
        return;
      case 'active':
        toast.success(t`Subscription active`, {
          description: t`Thank you. Google Play will email you the receipt.`,
        });
        return;
      case 'pending':
        toast.info(t`Payment pending`, {
          description: t`Your subscription starts when Google Play has received the payment.`,
        });
        return;
      case 'other-account':
        toast.error(t`Other Google account`, {
          description: t`The Google account on this phone does not pay for this Budgero account. Switch the account in Google Play and try again.`,
        });
        return;
      case 'already-subscribed':
        toast.error(t`You already have a subscription`, {
          description: t`Google Play will refund this purchase within three days.`,
        });
        return;
      case 'unconfirmed':
        toast.warning(t`Purchase not confirmed yet`, {
          description: t`Google Play accepted your purchase, but Budgero could not confirm it. Open this page again in a few minutes.`,
        });
        return;
      case 'unavailable':
        toast.error(t`Google Play is not available`, {
          description: t`Check that you are signed in to Google Play on this phone.`,
        });
        return;
      case 'failed':
        toast.error(t`Error`, {
          description: t`The purchase did not go through. Please try again.`,
        });
    }
  };

  const purchase = useMutation({
    mutationFn: async ({ planId, currentToken }: { planId: string; currentToken?: string }) => {
      if (!store) return 'unavailable' as const;
      return purchasePlan(store, planId, currentToken);
    },
    onSuccess: async (outcome) => {
      if (outcome === 'active') await refreshAccess();
      report(outcome);
    },
  });

  const manage = useMutation({
    mutationFn: () => openPlaySubscriptions(store?.productId),
    onError: () => report('unavailable'),
  });

  // A purchase can be missing on the server when the app was closed right
  // after paying: look for one on the phone once per visit, without messages.
  const { mutate: restore } = useMutation({
    mutationFn: restorePurchases,
    onSuccess: async (outcome) => {
      if (outcome === 'active') await refreshAccess();
    },
  });
  const restored = useRef(false);
  const status = user?.subscription_status;
  useEffect(() => {
    if (!store || !status || restored.current) return;
    if (status === 'active' || status === 'lifetime' || status === 'past_due') return;
    restored.current = true;
    restore(store);
  }, [store, status, restore]);

  return {
    inApp,
    plans: store?.plans ?? [],
    isLoading: inApp && storeQuery.isPending,
    /** False when this app version or server does not sell subscriptions. */
    isOffered: !!store || storeQuery.isError,
    purchase,
    manage,
  };
}
