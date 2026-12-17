import { AccountTypeLabel } from '@entities/account/ui/AccountTypeLabel';
import { Trans } from '@lingui/react/macro';
import React from 'react';
import { AlertTriangle, CalendarClock } from 'lucide-react';
import { AccountGlyph } from '@entities/account/ui/AccountGlyph';
import { formatPlainDate } from '@shared/lib/date-format';

export interface AccountHeaderProps {
  accountName: string;
  accountType: string;
  accountCurrency: string;
  reconciledAt: string | null | undefined;
  /** An edit changed the reconciled balance since that reconcile. */
  reconcileStale?: boolean;
}

export const AccountHeader = React.memo(function AccountHeader({
  accountName,
  accountType,
  accountCurrency,
  reconciledAt,
  reconcileStale = false,
}: AccountHeaderProps) {
  return (
    <div className="flex min-w-0 items-center gap-3">
      <AccountGlyph
        type={accountType}
        currency={accountCurrency}
        variant="chip"
        className="size-10 rounded-xl"
      />
      <div className="min-w-0">
        <h1 className="truncate text-lg font-semibold tracking-tight text-foreground">
          {accountName}
        </h1>
        <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          <AccountTypeLabel type={accountType} />
          <span aria-hidden>·</span>
          <span>{accountCurrency}</span>
          {reconciledAt && (
            <>
              <span aria-hidden>·</span>
              <span className="inline-flex items-center gap-1">
                <Trans>
                  <CalendarClock className="size-3" />
                  Reconciled {formatPlainDate(new Date(reconciledAt))}
                </Trans>
              </span>
              {reconcileStale && (
                <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-400">
                  <AlertTriangle className="size-3" aria-hidden />
                  <Trans>Reconciled balance changed, reconcile again</Trans>
                </span>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
});
