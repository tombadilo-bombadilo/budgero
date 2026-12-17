import { Trans, useLingui } from '@lingui/react/macro';
import React from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@shared/ui/card';
import { Button } from '@shared/ui/button';
import { Separator } from '@shared/ui/separator';
import { Badge } from '@shared/ui/badge';
import { Spinner } from '@shared/ui/spinner';
import { formatPlanAmount } from '@features/subscription/lib/play-billing';
import { cn } from '@shared/lib/utils';
import { CreditCard, ExternalLink } from 'lucide-react';
import type { SubscriptionViewModel } from '@pages/settings/subscription/useSubscriptionViewModel';

interface PlanSelectionProps {
  vm: SubscriptionViewModel;
}

export const PlanSelection = React.memo(function PlanSelection({ vm }: PlanSelectionProps) {
  const { t } = useLingui();

  const {
    plans,
    plansLoading,
    purchasesOffered,
    yearlySavingsPercent,
    inApp,
    billingPortalAvailable,
    canStartSubscription,
    handleStartSubscription,
    checkoutPending,
  } = vm;

  const orderedPlans = [...plans].sort((a, b) => {
    if (a.interval === 'year' && b.interval !== 'year') return -1;
    if (a.interval !== 'year' && b.interval === 'year') return 1;
    return a.price - b.price;
  });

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
            {plansLoading ? (
              <div className="flex justify-center py-6">
                <Spinner size="md" className="text-gray-400" />
              </div>
            ) : !purchasesOffered ? (
              <p className="text-sm text-gray-600 dark:text-gray-400">
                <Trans>Subscriptions are not available in this version of the app yet.</Trans>
              </p>
            ) : plans.length === 0 ? (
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
                  const yearlyMonthlyEquivalent =
                    isYearly && monthlyEquivalent !== null
                      ? formatPlanAmount(monthlyEquivalent, plan.currency)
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
                              {yearlyMonthlyEquivalent}/month
                            </span>
                            {yearlySavingsPercent > 0 ? (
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
                        disabled={checkoutPending}
                        loading={checkoutPending}
                        onClick={() => handleStartSubscription(plan.id)}
                      >
                        {checkoutPending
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
            {inApp && plans.length > 0 && (
              <p className="text-xs text-muted-foreground">
                <Trans>
                  Google Play charges your account now and renews the plan automatically until you
                  cancel. You can cancel here or in Google Play at any time.
                </Trans>
              </p>
            )}
          </CardContent>
        </Card>
      ) : null}

      {billingPortalAvailable ? <BillingManagement vm={vm} /> : null}
    </div>
  );
});

function BillingManagement({ vm }: PlanSelectionProps) {
  const { t } = useLingui();
  const { inApp, billedByGooglePlay, isExpired, handleManageSubscription, managePending } = vm;

  // Bought on the web: the Android app only says so. Google does not allow
  // links to another payment page here.
  if (inApp && !billedByGooglePlay) {
    if (isExpired) return null;
    return (
      <Card>
        <BillingHeader />
        <CardContent>
          <p className="text-sm text-gray-600 dark:text-gray-400">
            <Trans>
              You did not subscribe in this app, so Google Play does not manage your subscription.
              You can change your plan or payment method where you subscribed.
            </Trans>
          </p>
        </CardContent>
      </Card>
    );
  }

  if (billedByGooglePlay) {
    return (
      <Card>
        <BillingHeader />
        <CardContent className="space-y-3 text-sm text-gray-600 dark:text-gray-400">
          <p>
            <Trans>
              You subscribed through Google Play. Google Play handles your payment method, receipts
              and renewals.
            </Trans>
          </p>
          {!inApp && (
            <p>
              <Trans>To change your plan, use the Budgero app on your Android phone.</Trans>
            </p>
          )}
          <Button
            onClick={handleManageSubscription}
            disabled={managePending}
            loading={managePending}
            variant="outline"
            className="flex items-center gap-2"
          >
            <ExternalLink className="w-4 h-4" />
            {t`Manage in Google Play`}
          </Button>
        </CardContent>
      </Card>
    );
  }

  return (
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
            Payment methods, invoice downloads, and billing info updates are handled in your billing
            portal. Click below to generate a secure, pre-signed session.
            <Button
              onClick={handleManageSubscription}
              disabled={managePending}
              loading={managePending}
              variant="outline"
              className="mt-2 flex items-center gap-2"
            >
              {managePending ? (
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
  );
}

function BillingHeader() {
  return (
    <CardHeader>
      <CardTitle className="flex items-center gap-2">
        <Trans>
          <CreditCard className="w-5 h-5" />
          Billing Management
        </Trans>
      </CardTitle>
    </CardHeader>
  );
}
