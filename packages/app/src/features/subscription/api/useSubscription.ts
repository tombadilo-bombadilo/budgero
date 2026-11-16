import { useLingui } from '@lingui/react/macro';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { subscriptionApi } from '@shared/api/api-client';
import { toast } from 'sonner';
import { openPaddleCheckout } from '@features/subscription/lib/paddle';

export function useSubscriptionPlans() {
  return useQuery({
    queryKey: ['subscription', 'plans'],
    queryFn: subscriptionApi.getPlans,
    staleTime: 1000 * 60 * 30, // 30 minutes - plans don't change often
  });
}

export function useSubscriptionInvoices() {
  return useQuery({
    queryKey: ['subscription', 'invoices'],
    queryFn: subscriptionApi.getInvoices,
    staleTime: 1000 * 60 * 5, // 5 minutes
  });
}

export function useSubscriptionDetails(subscriptionId?: string) {
  return useQuery({
    queryKey: ['subscription', 'details', subscriptionId ?? 'none'],
    queryFn: subscriptionApi.getDetails,
    enabled: !!subscriptionId,
    staleTime: 1000 * 60 * 5,
  });
}

export function useCancelSubscription() {
  const { t } = useLingui();

  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: subscriptionApi.cancelSubscription,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['profile'] });
      void queryClient.invalidateQueries({ queryKey: ['subscription'] });

      toast.success(t`Subscription Cancelled`, {
        description: t`Your subscription has been cancelled. You will have access until the end of the billing period.`,
      });
    },
    onError: () => {
      toast.error(t`Error`, {
        description: t`Failed to cancel subscription. Please try again.`,
      });
    },
  });
}

export function useResumeSubscription() {
  const { t } = useLingui();

  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: subscriptionApi.resumeSubscription,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['profile'] });
      void queryClient.invalidateQueries({ queryKey: ['subscription'] });

      toast.success(t`Subscription Resumed`, {
        description: t`Your subscription has been resumed successfully.`,
      });
    },
    onError: () => {
      toast.error(t`Error`, {
        description: t`Failed to resume subscription. Please try again.`,
      });
    },
  });
}

export function useUpdateSubscriptionPlan() {
  const { t } = useLingui();

  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (variantId: string) => subscriptionApi.updatePlan(variantId),
    onSuccess: async () => {
      await Promise.all([
        queryClient.refetchQueries({ queryKey: ['profile'] }),
        queryClient.refetchQueries({ queryKey: ['subscription'] }),
      ]);

      toast.success(t`Plan Updated`, {
        description: t`Your subscription plan has been updated successfully.`,
      });
    },
    onError: () => {
      toast.error(t`Error`, {
        description: t`Failed to update plan. Please try again.`,
      });
    },
  });
}

// Create checkout session mutation. Paddle checkouts open as an overlay on
// this page, Creem's hosted checkout replaces it (both land on
// /subscription/success); Lemon Squeezy opens in a new tab.
export function useCreateCheckout() {
  const { t } = useLingui();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ variantId }: { variantId: string }) => {
      const data = await subscriptionApi.createCheckout(variantId);
      if (data.provider === 'paddle') {
        if (!data.transaction_id || !data.client_token) {
          throw new Error('Paddle checkout response is missing transaction_id or client_token');
        }
        await openPaddleCheckout(
          { clientToken: data.client_token, environment: data.environment ?? 'production' },
          data.transaction_id,
          (event) => {
            if (event.name === 'checkout.completed') {
              void queryClient.invalidateQueries({ queryKey: ['profile'] });
              void queryClient.invalidateQueries({ queryKey: ['subscription'] });
            }
          }
        );
      } else if (data.provider === 'creem') {
        // Hosted checkout; Creem returns to /subscription/success.
        window.location.assign(data.url);
      } else {
        window.open(data.url, '_blank');
      }
      return data;
    },
    onError: () => {
      toast.error(t`Error`, {
        description: t`Failed to create checkout session. Please try again.`,
      });
    },
  });
}

export function useCustomerPortal() {
  const { t } = useLingui();

  return useMutation({
    mutationFn: subscriptionApi.getCustomerPortal,
    onSuccess: (data) => {
      window.open(data.url, '_blank');
    },
    onError: () => {
      toast.error(t`Error`, {
        description: t`Failed to open billing portal. Please try again.`,
      });
    },
  });
}
