import { Trans, useLingui } from '@lingui/react/macro';
import React from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@shared/ui/card';
import { Button } from '@shared/ui/button';
import { Separator } from '@shared/ui/separator';
import { Badge } from '@shared/ui/badge';
import { cn } from '@shared/lib/utils';
import { CreditCard, ExternalLink } from 'lucide-react';
import type { SubscriptionViewModel } from '@pages/settings/subscription/useSubscriptionViewModel';

const PROVIDER_LABELS: Record<string, string> = {
  paddle: 'Paddle',
  polar: 'Polar',
  creem: 'Creem',
  lemonsqueezy: 'Lemon Squeezy',
};

interface PlanSelectionProps {
  vm: SubscriptionViewModel;
}

export const PlanSelection = React.memo(function PlanSelection({ vm }: PlanSelectionProps) {
  const { t } = useLingui();

  const {
    plans,
    billingPortalAvailable,
    canStartSubscription,
    handleManageSubscription,
    portalMutation,
    handleStartSubscription,
    checkoutMutation,
    availableProviders,
    activeProvider,
    setDevProvider,
  } = vm;

  const orderedPlans = [...plans].sort((a, b) => {
    if (a.interval === 'year' && b.interval !== 'year') return -1;
    if (a.interval !== 'year' && b.interval === 'year') return 1;
    return a.price - b.price;
  });
  const monthlyPlan = plans.find((plan) => plan.interval === 'month');

  if (!canStartSubscription && !billingPortalAvailable) {
    return null;
  }

  return (
    <div className="space-y-6">
      {canStartSubscription ? (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Trans>
                <CreditCard className="w-5 h-5" />
                Choose a Plan
              </Trans>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {availableProviders.length > 1 && (
              // QA only (DEV_TOOLS_ENABLED): pick which provider's checkout to open.
              <div className="flex flex-wrap items-center gap-2 rounded-md border border-dashed p-2 text-xs">
                <span className="font-mono text-muted-foreground">QA checkout via</span>
                {availableProviders.map((p) => (
                  <Button
                    key={p}
                    size="sm"
                    variant={p === activeProvider ? 'default' : 'outline'}
                    onClick={() => setDevProvider(p)}
                  >
                    {PROVIDER_LABELS[p] ?? p}
                  </Button>
                ))}
              </div>
            )}
            {plans.length === 0 ? (
              <p className="text-sm text-gray-600 dark:text-gray-400">
                <Trans>Plans are not available right now. Please try again in a moment.</Trans>
              </p>
            ) : (
              <div className="grid gap-3 md:grid-cols-2">
                {orderedPlans.map((plan) => {
                  const isYearly = plan.interval === 'year';
                  const monthsCovered =
                    plan.interval === 'year'
                      ? 12 * Math.max(plan.interval_count || 1, 1)
                      : plan.interval === 'month'
                        ? Math.max(plan.interval_count || 1, 1)
                        : null;
                  const monthlyEquivalent =
                    monthsCovered && monthsCovered > 0 ? plan.price / 100 / monthsCovered : null;
                  const yearlyMonthlyEquivalent = isYearly
                    ? (monthlyEquivalent?.toFixed(2) ?? null)
                    : null;
                  const yearlySavingsPercent =
                    isYearly && monthlyPlan
                      ? Math.max(0, Math.round((1 - plan.price / (monthlyPlan.price * 12)) * 100))
                      : null;
                  return (
                    <div
                      key={plan.id}
                      className={cn(
                        'flex h-full flex-col rounded-lg border p-4 md:p-5',
                        isYearly
                          ? 'border-primary bg-primary/5 ring-1 ring-primary'
                          : 'border-border bg-card'
                      )}
                    >
                      <div className="flex min-h-6 items-center justify-between gap-2">
                        <h3 className="text-sm font-semibold text-foreground">
                          {isYearly ? t`Yearly` : t`Monthly`}
                        </h3>
                        {isYearly && (
                          <Badge>
                            <Trans>Recommended</Trans>
                          </Badge>
                        )}
                      </div>

                      <div className="mt-3 flex items-baseline gap-1">
                        <p className="text-3xl font-semibold tracking-tight tabular-nums text-foreground">
                          {plan.price_formatted}
                        </p>
                        <p className="text-sm text-muted-foreground">
                          {isYearly ? '/year' : '/month'}
                        </p>
                      </div>

                      <p className="mt-1 min-h-4 text-xs text-muted-foreground">
                        {isYearly && yearlyMonthlyEquivalent ? (
                          <>
                            <span className="font-medium text-foreground">
                              ${yearlyMonthlyEquivalent}/month
                            </span>
                            {yearlySavingsPercent && yearlySavingsPercent > 0 ? (
                              <Trans> · save {yearlySavingsPercent}% vs. monthly</Trans>
                            ) : null}
                          </>
                        ) : (
                          <Trans>Cancel anytime</Trans>
                        )}
                      </p>

                      <div className="mt-5 flex-1" />

                      <Button
                        className="w-full"
                        variant={isYearly ? 'default' : 'outline'}
                        disabled={checkoutMutation.isPending}
                        loading={checkoutMutation.isPending}
                        onClick={() => handleStartSubscription(plan.id)}
                      >
                        {checkoutMutation.isPending
                          ? t`Opening checkout...`
                          : isYearly
                            ? t`Start yearly plan`
                            : t`Start monthly plan`}
                      </Button>
                    </div>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>
      ) : null}

      {billingPortalAvailable ? (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Trans>
                <CreditCard className="w-5 h-5" />
                Billing Management
              </Trans>
            </CardTitle>
            <CardDescription>
              <Trans>Update payment methods, download invoices, or manage billing details</Trans>
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="text-sm text-gray-600 dark:text-gray-400">
              <Trans>
                Payment methods, invoice downloads, and billing info updates are handled in your
                billing portal. Click below to generate a secure, pre-signed session.
                <Button
                  onClick={handleManageSubscription}
                  disabled={portalMutation.isPending}
                  loading={portalMutation.isPending}
                  variant="outline"
                  className="mt-2 flex items-center gap-2"
                >
                  {portalMutation.isPending ? (
                    t`Preparing portal...`
                  ) : (
                    <>
                      <ExternalLink className="w-4 h-4" />
                      Open billing portal
                    </>
                  )}
                </Button>
              </Trans>
            </div>

            <Separator />

            <div className="space-y-3 text-sm text-gray-600 dark:text-gray-300">
              <p className="font-medium text-gray-900 dark:text-white">
                <Trans>In the billing portal, you can:</Trans>
              </p>
              <ul className="list-disc list-inside space-y-1 ml-4">
                <li>
                  <Trans>Update payment methods and billing information</Trans>
                </li>
                <li>
                  <Trans>Download invoices and payment history</Trans>
                </li>
                <li>
                  <Trans>Update billing address and tax information</Trans>
                </li>
              </ul>
            </div>
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
});
