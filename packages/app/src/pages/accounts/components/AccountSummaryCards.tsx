import { Trans, useLingui } from '@lingui/react/macro';
import React from 'react';
import { ArrowUpRight, ArrowDownRight, CheckCircle2 } from 'lucide-react';
import { PayoffSimulator } from '@features/debt/ui/PayoffSimulator';
import { formatSafeMilli } from '@shared/lib/currency/milli';
import type { LiabilityInfo, TransactionStats } from '../account-page.utils';
import { FlowStat } from './FlowStat';

export interface AccountSummaryCardsProps {
  accountId: number;
  displayBalanceToday: number;
  /** Balance of cleared and reconciled transactions */
  displayClearedBalance: number;
  transactionStats: TransactionStats;
  displayLiabilityInfo: LiabilityInfo | null;
  balanceAccountToday: number;
  formatter: Intl.NumberFormat;
  /** Rate-driven value-change stat (foreign-currency accounts only). */
  valueChangeSlot?: React.ReactNode;
  /** Primary register actions (e.g. Reconcile, Add Transaction) aligned to the right. */
  actionsSlot?: React.ReactNode;
}

export const AccountSummaryCards = React.memo(function AccountSummaryCards({
  accountId,
  displayBalanceToday,
  displayClearedBalance,
  transactionStats,
  displayLiabilityInfo,
  balanceAccountToday,
  formatter,
  valueChangeSlot,
  actionsSlot,
}: AccountSummaryCardsProps) {
  const { t } = useLingui();

  return (
    <section className="overflow-hidden rounded-xl border border-border/60 bg-card">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3 px-4 py-3 tabular-nums">
        <div>
          <span className="text-xs text-muted-foreground">
            <Trans>Balance</Trans>
          </span>
          <p className="text-lg font-bold tracking-tight text-foreground">
            {formatSafeMilli(formatter, displayBalanceToday)}
          </p>
        </div>

        <div>
          <span className="text-xs text-muted-foreground">
            <Trans>Cleared</Trans>
          </span>
          <p className="text-sm font-medium leading-7 text-muted-foreground">
            {formatSafeMilli(formatter, displayClearedBalance)}
          </p>
        </div>

        <div className="h-8 w-px bg-border/60" />

        <FlowStat
          icon={ArrowUpRight}
          label={t`Inflow`}
          value={formatSafeMilli(formatter, transactionStats.totalInflow)}
          color="success"
          tooltip={t`Total inflow from recent ${transactionStats.recentCount} transactions`}
        />

        <FlowStat
          icon={ArrowDownRight}
          label={t`Outflow`}
          value={formatSafeMilli(formatter, transactionStats.totalOutflow)}
          color="destructive"
          tooltip={t`Total outflow from recent ${transactionStats.recentCount} transactions`}
        />

        {valueChangeSlot && (
          <>
            <div className="h-8 w-px bg-border/60" />
            {valueChangeSlot}
          </>
        )}

        {actionsSlot && (
          <div className="ml-auto flex shrink-0 items-center gap-2">{actionsSlot}</div>
        )}
      </div>

      {displayLiabilityInfo && (
        <div className="border-t border-border/50 bg-muted/20">
          {balanceAccountToday > 0 ? (
            <div className="flex items-start gap-2.5 px-4 py-2.5">
              <div className="mt-0.5 shrink-0 text-success">
                <CheckCircle2 className="size-4" />
              </div>
              <div>
                <div className="text-sm font-semibold text-success">
                  <Trans>Paid off - congratulations!</Trans>
                </div>
                <div className="text-xs text-muted-foreground">
                  <Trans>
                    This liability now has a positive balance. There's nothing to pay off right now.
                  </Trans>
                </div>
              </div>
            </div>
          ) : (
            // The row button owns the padding so the whole strip opens the plan.
            <PayoffSimulator
              // A payment tried on one loan must not carry over to the next.
              key={accountId}
              outstanding={displayLiabilityInfo.outstanding}
              apr={displayLiabilityInfo.apr}
              aprSchedule={displayLiabilityInfo.aprSchedule}
              nextAprChange={displayLiabilityInfo.nextAprChange}
              minPayment={displayLiabilityInfo.minPayment}
              formatter={formatter}
              initial={displayLiabilityInfo.minPayment}
              className="rounded-none px-4 py-2.5"
            />
          )}
        </div>
      )}
    </section>
  );
});
