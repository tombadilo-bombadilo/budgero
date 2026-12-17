import { Trans, useLingui } from '@lingui/react/macro';
import React from 'react';
import {
  formatDate as format,
  formatRelativeToNow as formatDistanceToNow,
} from '@shared/lib/date-format';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@shared/ui/card';
import { Button } from '@shared/ui/button';
import { Badge } from '@shared/ui/badge';
import {
  Crown,
  Clock,
  AlertTriangle,
  CheckCircle,
  RefreshCw,
  XCircle,
  ArrowUpDown,
} from 'lucide-react';
import { CardBrandIcon } from '@shared/ui/card-brand-icon';
import type { SubscriptionViewModel } from '@pages/settings/subscription/useSubscriptionViewModel';

interface SubscriptionStatusCardProps {
  vm: SubscriptionViewModel;
}

function StatusIcon({
  status,
  isFoundingMember,
  hasBetaAccess,
}: {
  status: string;
  isFoundingMember: boolean;
  hasBetaAccess: boolean;
}) {
  if (isFoundingMember) return <Crown className="w-4 h-4" />;
  if (hasBetaAccess) return <Clock className="w-4 h-4" />;

  switch (status) {
    case 'active':
      return <CheckCircle className="w-4 h-4" />;
    case 'trialing':
    case 'on_trial':
      return <Clock className="w-4 h-4" />;
    case 'cancelled':
    case 'expired':
    case 'past_due':
    case 'unpaid':
    default:
      return <AlertTriangle className="w-4 h-4" />;
  }
}

export const SubscriptionStatusCard = React.memo(function SubscriptionStatusCard({
  vm,
}: SubscriptionStatusCardProps) {
  const { t } = useLingui();

  const {
    user,
    subscriptionDetails,
    effectiveSubscriptionStatus,
    betaExpiresAt,
    daysLeftInBeta,
    trialEndsAt,
    daysLeftInTrial,
    trialTimeLeftLabel,
    cancelledEndDate,
    daysLeftCancelled,
    nextBillingDate,
    currentPeriodEnd,
    isTrialing,
    isActive,
    isLifetime,
    isPastDue,
    isUnpaid,
    isFoundingMember,
    hasBetaAccess,
    userIsCancelled,
    planName,
    planIntervalLabel,
    getStatusColor,
    getStatusText,
    setShowCancelDialog,
    setShowPlanChangeDialog,
    handleResumeSubscription,
    cancelMutation,
    resumeMutation,
    planChangePending,
    canChangePlan,
    inApp,
    billedByGooglePlay,
  } = vm;

  if (!user) return null;

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between">
          <div>
            <CardTitle className="flex items-center gap-2">
              <Trans>
                <Crown className="w-5 h-5 text-yellow-500" />
                Current Plan
              </Trans>
            </CardTitle>
            <CardDescription>
              <Trans>Your current subscription status</Trans>
            </CardDescription>
          </div>
          <div className="flex items-center gap-2">
            <Badge
              className={`flex items-center gap-1 ${getStatusColor(effectiveSubscriptionStatus)}`}
            >
              <StatusIcon
                status={effectiveSubscriptionStatus}
                isFoundingMember={isFoundingMember}
                hasBetaAccess={hasBetaAccess}
              />
              {getStatusText(effectiveSubscriptionStatus)}
            </Badge>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid md:grid-cols-2 gap-4">
          <div>
            <h3 className="font-semibold text-gray-900 dark:text-white mb-2">
              <Trans>Plan Details</Trans>
            </h3>
            <div className="space-y-2 text-sm">
              <div className="flex justify-between">
                <span className="text-gray-600 dark:text-gray-300">
                  <Trans>Plan:</Trans>
                </span>
                <span className="font-medium">{planName || t`Plan not set`}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-gray-600 dark:text-gray-300">
                  <Trans>Billing cadence:</Trans>
                </span>
                <span className="font-medium">{planIntervalLabel ?? t`Not set`}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-gray-600 dark:text-gray-300">
                  <Trans>Status:</Trans>
                </span>
                <span className="font-medium">{getStatusText(effectiveSubscriptionStatus)}</span>
              </div>
              {isFoundingMember && (
                <div className="flex justify-between">
                  <span className="text-gray-600 dark:text-gray-300">
                    <Trans>Access Type:</Trans>
                  </span>
                  <span className="font-medium text-purple-600">
                    <Trans>Lifetime Access</Trans>
                  </span>
                </div>
              )}
              {hasBetaAccess && (
                <div className="flex justify-between">
                  <span className="text-gray-600 dark:text-gray-300">
                    <Trans>Access Type:</Trans>
                  </span>
                  <span className="font-medium text-indigo-600">
                    <Trans>Free Access</Trans>
                  </span>
                </div>
              )}
            </div>
          </div>

          <div>
            <h3 className="font-semibold text-gray-900 dark:text-white mb-2">
              <Trans>Billing Information</Trans>
            </h3>
            <div className="space-y-2 text-sm">
              {subscriptionDetails?.card_brand && (
                <div className="flex justify-between items-center">
                  <span className="text-gray-600 dark:text-gray-300">
                    <Trans>Payment method:</Trans>
                  </span>
                  <div className="flex items-center gap-2">
                    <CardBrandIcon brand={subscriptionDetails.card_brand} className="h-5 w-8" />
                    {subscriptionDetails.card_last_four && (
                      <span className="font-medium text-sm">
                        •••• {subscriptionDetails.card_last_four}
                      </span>
                    )}
                  </div>
                </div>
              )}
              {isFoundingMember && (
                <>
                  <div className="flex justify-between">
                    <span className="text-gray-600 dark:text-gray-300">
                      <Trans>Payment:</Trans>
                    </span>
                    <span className="font-medium">
                      <Trans>Founding Member</Trans>
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-gray-600 dark:text-gray-300">
                      <Trans>Expires:</Trans>
                    </span>
                    <span className="font-medium text-purple-600">
                      <Trans>Never</Trans>
                    </span>
                  </div>
                </>
              )}
              {hasBetaAccess && betaExpiresAt && (
                <>
                  <div className="flex justify-between">
                    <span className="text-gray-600 dark:text-gray-300">
                      <Trans>Free access ends:</Trans>
                    </span>
                    <span className="font-medium">{format(betaExpiresAt, 'MMM dd, yyyy')}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-gray-600 dark:text-gray-300">
                      <Trans>Days left:</Trans>
                    </span>
                    <span className="font-medium text-indigo-600">
                      <Trans>{daysLeftInBeta} days</Trans>
                    </span>
                  </div>
                </>
              )}
              {isTrialing && trialEndsAt && (
                <>
                  <div className="flex justify-between">
                    <span className="text-gray-600 dark:text-gray-300">
                      <Trans>Trial ends:</Trans>
                    </span>
                    <span className="font-medium">{format(trialEndsAt, 'MMM dd, yyyy')}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-gray-600 dark:text-gray-300">
                      <Trans>Time left:</Trans>
                    </span>
                    <span className="font-medium text-blue-600">{trialTimeLeftLabel}</span>
                  </div>
                </>
              )}

              {!isTrialing &&
                effectiveSubscriptionStatus === 'expired' &&
                trialEndsAt &&
                user.subscription_status !== 'expired' && (
                  <div className="flex justify-between">
                    <span className="text-gray-600 dark:text-gray-300">
                      <Trans>Trial ended:</Trans>
                    </span>
                    <span className="font-medium">{format(trialEndsAt, 'MMM dd, yyyy')}</span>
                  </div>
                )}

              {isActive && !isTrialing && trialEndsAt && !currentPeriodEnd && (
                <>
                  <div className="flex justify-between">
                    <span className="text-gray-600 dark:text-gray-300">
                      <Trans>Trial ends:</Trans>
                    </span>
                    <span className="font-medium">{format(trialEndsAt, 'MMM dd, yyyy')}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-gray-600 dark:text-gray-300">
                      <Trans>Time left:</Trans>
                    </span>
                    <span className="font-medium text-blue-600">{trialTimeLeftLabel}</span>
                  </div>
                </>
              )}

              {isActive && nextBillingDate && (
                <>
                  <div className="flex justify-between">
                    <span className="text-gray-600 dark:text-gray-300">
                      <Trans>Next billing:</Trans>
                    </span>
                    <span className="font-medium">{format(nextBillingDate, 'MMM dd, yyyy')}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-gray-600 dark:text-gray-300">
                      <Trans>Renews in:</Trans>
                    </span>
                    <span className="font-medium">{formatDistanceToNow(nextBillingDate)}</span>
                  </div>
                </>
              )}

              {userIsCancelled && cancelledEndDate && (
                <>
                  <div className="flex justify-between">
                    <span className="text-gray-600 dark:text-gray-300">
                      <Trans>Access until:</Trans>
                    </span>
                    <span className="font-medium">{format(cancelledEndDate, 'MMM dd, yyyy')}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-gray-600 dark:text-gray-300">
                      <Trans>Days remaining:</Trans>
                    </span>
                    <span className="font-medium text-orange-600">
                      {daysLeftCancelled} {daysLeftCancelled === 1 ? 'day' : 'days'}
                    </span>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>

        {/* Founding Member Info */}
        {isFoundingMember && (
          <div className="bg-purple-50 dark:bg-purple-900/20 border border-purple-200 dark:border-purple-800 rounded-lg p-4">
            <div className="flex items-start gap-3">
              <Crown className="w-5 h-5 text-purple-600 mt-0.5" />
              <div className="flex-1">
                <h4 className="font-medium text-purple-900 dark:text-purple-100">
                  <Trans>Founding Member</Trans>
                </h4>
                <p className="text-sm text-purple-700 dark:text-purple-200 mt-1">
                  <Trans>
                    You have lifetime access to Budgero. Thank you for being a founding member!
                    Enjoy all features without any recurring payments.
                  </Trans>
                </p>
              </div>
            </div>
          </div>
        )}

        {/* Beta Access Info */}
        {hasBetaAccess && betaExpiresAt && (
          <div className="bg-indigo-50 dark:bg-indigo-900/20 border border-indigo-200 dark:border-indigo-800 rounded-lg p-4">
            <div className="flex items-start gap-3">
              <Clock className="w-5 h-5 text-indigo-600 mt-0.5" />
              <div className="flex-1">
                <h4 className="font-medium text-indigo-900 dark:text-indigo-100">
                  <Trans>Free Access</Trans>
                </h4>
                <p className="text-sm text-indigo-700 dark:text-indigo-200 mt-1">
                  <Trans>
                    You have full, unlimited access to every Budgero feature—on us—until{' '}
                    <span className="font-semibold">{format(betaExpiresAt, 'MMMM dd, yyyy')}</span>.
                    Thanks for being part of Budgero.
                    {daysLeftInBeta <= 7 && (
                      <span className="font-semibold">
                        <Trans>Only {daysLeftInBeta} days remaining!</Trans>
                      </span>
                    )}
                  </Trans>
                </p>
              </div>
            </div>
          </div>
        )}

        {/* Trial Info */}
        {isTrialing && (
          <div
            className={`border rounded-lg p-4 ${
              daysLeftInTrial <= 7
                ? 'bg-blue-50 dark:bg-blue-900/20 border-blue-200 dark:border-blue-800'
                : 'bg-gray-50 dark:bg-gray-900/20 border-gray-200 dark:border-gray-800'
            }`}
          >
            <div className="flex items-start gap-3">
              <Clock
                className={`w-5 h-5 mt-0.5 ${daysLeftInTrial <= 7 ? 'text-blue-600' : 'text-gray-600'}`}
              />
              <div className="flex-1">
                <h4
                  className={`font-medium ${
                    daysLeftInTrial <= 7
                      ? 'text-blue-900 dark:text-blue-100'
                      : 'text-gray-900 dark:text-gray-100'
                  }`}
                >
                  {daysLeftInTrial <= 7 ? t`Trial Ending Soon` : t`Free Trial Active`}
                </h4>
                <p
                  className={`text-sm mt-1 ${
                    daysLeftInTrial <= 7
                      ? 'text-blue-700 dark:text-blue-200'
                      : 'text-gray-700 dark:text-gray-200'
                  }`}
                >
                  <Trans>
                    Your free trial expires in {trialTimeLeftLabel}.{' '}
                    {user.customer_id ? (
                      <>
                        We'll process your first subscription charge on{' '}
                        <span className="font-semibold">
                          {trialEndsAt
                            ? format(trialEndsAt, 'MMM dd, yyyy')
                            : t`your trial end date`}
                        </span>{' '}
                        when your trial ends. You can review or change your billing details anytime
                        from the billing portal below.
                      </>
                    ) : (
                      <>
                        Enjoy full access to Budgero during your trial. When your trial ends, you'll
                        need to subscribe to continue using the app.
                      </>
                    )}
                  </Trans>
                </p>
              </div>
            </div>
          </div>
        )}

        {/* Cancellation Warning */}
        {userIsCancelled && cancelledEndDate && new Date() < cancelledEndDate && (
          <div className="bg-yellow-50 dark:bg-yellow-900/20 border border-yellow-200 dark:border-yellow-800 rounded-lg p-4">
            <div className="flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-yellow-600 mt-0.5" />
              <div>
                <h4 className="font-medium text-yellow-900 dark:text-yellow-100">
                  <Trans>Subscription Cancelled</Trans>
                </h4>
                <p className="text-sm text-yellow-700 dark:text-yellow-200 mt-1">
                  <Trans>
                    You'll continue to have access until {format(cancelledEndDate, 'MMM dd, yyyy')}.
                    You can reactivate anytime before then.
                  </Trans>
                </p>
              </div>
            </div>
          </div>
        )}

        {/* Past Due Warning */}
        {isPastDue && (
          <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg p-4">
            <div className="flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-red-600 mt-0.5" />
              <div>
                <h4 className="font-medium text-red-900 dark:text-red-100">
                  <Trans>Payment Failed</Trans>
                </h4>
                <p className="text-sm text-red-700 dark:text-red-200 mt-1">
                  <Trans>
                    Your payment failed. Please update your payment method to continue your
                    subscription.
                  </Trans>
                </p>
              </div>
            </div>
          </div>
        )}

        {/* Unpaid Warning */}
        {isUnpaid && (
          <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg p-4">
            <div className="flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-red-600 mt-0.5" />
              <div>
                <h4 className="font-medium text-red-900 dark:text-red-100">
                  <Trans>Payment Required</Trans>
                </h4>
                <p className="text-sm text-red-700 dark:text-red-200 mt-1">
                  <Trans>
                    We were unable to collect your subscription payment. Update your billing details
                    in the billing portal below to restore access.
                  </Trans>
                </p>
              </div>
            </div>
          </div>
        )}

        {/* Action Buttons */}
        <div className="flex flex-wrap gap-3 pt-2">
          {isActive && !isLifetime && (
            <>
              {canChangePlan && (
                <Button
                  variant="outline"
                  onClick={() => setShowPlanChangeDialog(true)}
                  disabled={planChangePending}
                >
                  <Trans>
                    <ArrowUpDown className="w-4 h-4 mr-2" />
                    Change Plan
                  </Trans>
                </Button>
              )}
              <Button
                variant="outline"
                onClick={() => setShowCancelDialog(true)}
                disabled={cancelMutation.isPending}
                className="text-red-600 hover:text-red-700"
              >
                <Trans>
                  <XCircle className="w-4 h-4 mr-2" />
                  Cancel Subscription
                </Trans>
              </Button>
            </>
          )}

          {/* Google Play subscriptions resume in the Play store; web ones on the web. */}
          {!inApp &&
            !billedByGooglePlay &&
            userIsCancelled &&
            cancelledEndDate &&
            new Date() < cancelledEndDate && (
              <Button
                onClick={handleResumeSubscription}
                disabled={resumeMutation.isPending}
                loading={resumeMutation.isPending}
              >
                <Trans>
                  <RefreshCw className="w-4 h-4 mr-2" />
                  Resume Subscription
                </Trans>
              </Button>
            )}
        </div>
      </CardContent>
    </Card>
  );
});
