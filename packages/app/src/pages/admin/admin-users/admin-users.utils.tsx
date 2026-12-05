import { Trans } from '@lingui/react/macro';
import { parseISO } from 'date-fns';
import { formatDate as format } from '@shared/lib/date-format';
import { AccessLevel, getUserAccessStatus, getAccessLevelDisplay } from '@shared/model/access';
import { Pill, type Tone } from '@pages/admin/components/admin-ui';
import type { User as AuthUser } from '@shared/model/auth';
import type { User } from '@features/admin/model/admin-users';

/** Format an ISO date string as e.g. "Jan 5, 2026"; em dash when missing. */
export function formatShortDate(value?: string | null) {
  if (!value) return '—';
  try {
    return format(parseISO(value), 'MMM d, yyyy');
  } catch {
    return value;
  }
}

const ACCESS_TONE: Partial<Record<AccessLevel, Tone>> = {
  [AccessLevel.ADMIN]: 'violet',
  [AccessLevel.FOUNDING_MEMBER]: 'amber',
  [AccessLevel.SUBSCRIBER]: 'green',
  [AccessLevel.TRIAL]: 'blue',
  [AccessLevel.BETA]: 'indigo',
  [AccessLevel.COLLABORATOR]: 'amber',
  [AccessLevel.NONE]: 'neutral',
};

export function getStatusBadge(user: User) {
  const accessStatus = getUserAccessStatus(user as unknown as AuthUser);
  return (
    <Pill tone={ACCESS_TONE[accessStatus.level] ?? 'neutral'}>
      {getAccessLevelDisplay(accessStatus.level)}
    </Pill>
  );
}

export function getSubscriptionInfo(user: User) {
  if (user.is_founding_member) {
    return (
      <span className="text-xs text-amber-700 dark:text-amber-400">
        <Trans>Lifetime access</Trans>
      </span>
    );
  }
  if (user.has_beta_access && user.beta_expires_at) {
    return (
      <span className="text-xs text-indigo-700 dark:text-indigo-400">
        <Trans>Free access until {formatShortDate(user.beta_expires_at)}</Trans>
      </span>
    );
  }
  if (user.subscription_status === 'active' && user.current_period_end) {
    return (
      <span className="text-xs text-emerald-700 dark:text-emerald-400">
        <Trans>Renews {formatShortDate(user.current_period_end)}</Trans>
      </span>
    );
  }
  if (
    (user.subscription_status === 'trialing' || user.subscription_status === 'on_trial') &&
    user.trial_ends_at
  ) {
    return (
      <span className="text-xs text-sky-700 dark:text-sky-400">
        <Trans>Trial until {formatShortDate(user.trial_ends_at)}</Trans>
      </span>
    );
  }
  if (user.subscription_status === 'cancelled' && user.subscription_ends_at) {
    return (
      <span className="text-xs text-red-700 dark:text-red-400">
        <Trans>Cancelled, ends {formatShortDate(user.subscription_ends_at)}</Trans>
      </span>
    );
  }
  return (
    <span className="text-xs text-muted-foreground">
      <Trans>No active subscription</Trans>
    </span>
  );
}

/** Case-insensitive match of a (trimmed) search term against a user's name, email, or id. */
export function matchesUserSearch(
  user: { name: string; email: string; id: string },
  searchTerm: string
): boolean {
  const term = searchTerm.trim().toLowerCase();
  if (!term) return true;
  return [user.name, user.email, user.id].some((value) => value.toLowerCase().includes(term));
}

export function filterUsers(users: User[], searchTerm: string): User[] {
  return users.filter((user) => matchesUserSearch(user, searchTerm));
}
