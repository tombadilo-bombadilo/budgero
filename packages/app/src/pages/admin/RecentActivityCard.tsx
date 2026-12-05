import { Trans, useLingui } from '@lingui/react/macro';
import type { LucideIcon } from 'lucide-react';
import { Ban, CreditCard, History, RotateCcw, Sparkles, UserPlus } from 'lucide-react';
import { formatRelativeToNow } from '@shared/lib/date-format';
import { paymentProviderName } from '@features/admin/model/admin-users';
import type { AdminActivityItem, AdminActivityType } from '@features/admin/model/admin-dashboard';
import { AdminCard, EmptyState, IconChip, Pill, type Tone } from './components/admin-ui';
import { formatUsd } from './revenue.utils';

const STYLE: Record<AdminActivityType, { icon: LucideIcon; tone: Tone }> = {
  signup: { icon: UserPlus, tone: 'blue' },
  subscription: { icon: Sparkles, tone: 'green' },
  payment: { icon: CreditCard, tone: 'green' },
  refund: { icon: RotateCcw, tone: 'amber' },
  cancellation: { icon: Ban, tone: 'red' },
};

/**
 * Newest account-level events: sign-ups, new subscriptions, renewals,
 * refunds and cancellations. Never budget contents.
 */
export function RecentActivityCard({
  items,
  limit = 10,
  className,
}: {
  items: AdminActivityItem[];
  limit?: number;
  className?: string;
}) {
  const { t, i18n } = useLingui();
  const locale = i18n.locale || 'en';
  const money = (cents?: number) => (cents === undefined ? '' : formatUsd(cents, locale, 2));
  const plan = (interval?: string) =>
    interval === 'year' ? t`yearly` : interval === 'month' ? t`monthly` : '';

  const describe = (it: AdminActivityItem): string => {
    switch (it.type) {
      case 'signup':
        return t`Signed up`;
      case 'subscription': {
        const p = plan(it.interval);
        const amount = money(it.amountCents);
        return p ? t`Subscribed, ${p}, ${amount}` : t`Subscribed, ${amount}`;
      }
      case 'payment': {
        const amount = money(it.amountCents);
        return t`Renewal payment ${amount}`;
      }
      case 'refund': {
        const amount = money(it.amountCents);
        return t`Refunded ${amount}`;
      }
      case 'cancellation': {
        const p = plan(it.interval);
        return p ? t`Cancelled ${p} subscription` : t`Cancelled subscription`;
      }
      default:
        return '';
    }
  };

  const shown = items.slice(0, limit);

  return (
    <AdminCard
      icon={History}
      tone="indigo"
      title={<Trans>Recent activity</Trans>}
      description={<Trans>Sign-ups, subscriptions, payments and cancellations</Trans>}
      className={className}
    >
      {shown.length === 0 ? (
        <EmptyState icon={History}>
          <Trans>No activity yet. It fills as people sign up and pay.</Trans>
        </EmptyState>
      ) : (
        <ul className="divide-y" data-testid="recent-activity">
          {shown.map((it) => {
            const style = STYLE[it.type] ?? STYLE.signup;
            const name = it.user || it.email || t`Unknown account`;
            const time = formatRelativeToNow(Date.parse(it.timestamp), { addSuffix: true });
            return (
              <li key={it.id} className="flex items-center gap-3 py-2.5 first:pt-0 last:pb-0">
                <IconChip icon={style.icon} tone={style.tone} />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span className="truncate text-sm font-medium">{name}</span>
                    {it.email && it.email !== name && (
                      <span className="truncate text-xs text-muted-foreground">{it.email}</span>
                    )}
                  </div>
                  <div className="text-xs text-muted-foreground">{describe(it)}</div>
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1">
                  <span className="text-xs text-muted-foreground tabular-nums">{time}</span>
                  {it.provider && <Pill>{paymentProviderName(it.provider)}</Pill>}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </AdminCard>
  );
}
