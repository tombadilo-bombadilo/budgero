import { Trans } from '@lingui/react/macro';
import React from 'react';
import { ArrowUpRight, ArrowDownRight } from 'lucide-react';
import type { GetTransactionsByAccountRow, TransactionSplit } from '@budgero/core/browser';
import { useUiStore } from '@shared/store/useUiStore';
import { formatMaskedMilli } from '@shared/lib/privacy/mask-numbers';
import { getRunningBalance } from '@features/transactions/lib/running-balance';
import { SecondaryAmount } from '@features/transactions/ui/SecondaryAmount';

interface TransactionCardAmountsProps {
  transaction: GetTransactionsByAccountRow;
  currentFormatter: Intl.NumberFormat;
  accountLocalizer: Intl.NumberFormat;
  globalLocalizer: Intl.NumberFormat;
  transactionCurrencyDisplay: 'budget' | 'account';
  getPrimaryInflow: (transaction: GetTransactionsByAccountRow) => number;
  getPrimaryOutflow: (transaction: GetTransactionsByAccountRow) => number;
  getSecondaryInflow: (transaction: GetTransactionsByAccountRow) => number;
  getSecondaryOutflow: (transaction: GetTransactionsByAccountRow) => number;
  hideRunningBalance?: boolean;
  hideSecondaryAmounts?: boolean;
  /** Mobile Tight: primary amount only, denser type. */
  tight?: boolean;
  // For split transactions, use the total from splits instead of filtered transaction amount
  splits?: TransactionSplit[];
  splitTotal?: number;
}

export const TransactionCardAmounts = React.memo(function TransactionCardAmounts({
  transaction,
  currentFormatter,
  accountLocalizer,
  globalLocalizer,
  transactionCurrencyDisplay,
  getPrimaryInflow,
  getPrimaryOutflow,
  getSecondaryInflow,
  getSecondaryOutflow,
  hideRunningBalance = false,
  hideSecondaryAmounts = false,
  tight = false,
  splits = [],
  splitTotal,
}: TransactionCardAmountsProps) {
  const privacyMaskNumbers = useUiStore((state) => state.privacyMaskNumbers);
  // Transaction amounts and running balances are stored milliunits.
  const formatAmount = (formatter: Intl.NumberFormat, value: number) =>
    formatMaskedMilli(formatter, value, privacyMaskNumbers);

  const balanceValue = getRunningBalance(transaction, transactionCurrencyDisplay);

  // When splits exist, use the split total for accurate display
  // This handles cases where viewing from spending overview returns only filtered split amount
  const hasSplits = splits.length > 0;
  const isInflowTransaction =
    getPrimaryInflow(transaction) > 0 || (hasSplits && splits.some((s) => s.InflowConverted > 0));

  const primaryInflow =
    hasSplits && splitTotal !== undefined && isInflowTransaction
      ? splitTotal
      : getPrimaryInflow(transaction);
  const primaryOutflow =
    hasSplits && splitTotal !== undefined && !isInflowTransaction
      ? splitTotal
      : getPrimaryOutflow(transaction);

  return (
    <div className="text-right">
      {/* Primary amount display */}
      <div
        className={
          tight
            ? 'inline-flex items-center justify-end gap-0.5 text-[0.6875rem] font-semibold leading-none tabular-nums'
            : 'text-xs font-mono font-semibold inline-flex items-center justify-end gap-1 min-[1900px]:text-sm'
        }
      >
        {primaryInflow > 0 ? (
          <>
            {!tight && <ArrowDownRight className="h-3 w-3 text-success" />}
            <span className="text-success">+{formatAmount(currentFormatter, primaryInflow)}</span>
          </>
        ) : primaryOutflow > 0 ? (
          <>
            {!tight && <ArrowUpRight className="h-3 w-3 text-destructive" />}
            <span className="text-destructive">
              -{formatAmount(currentFormatter, primaryOutflow)}
            </span>
          </>
        ) : (
          <span className="text-muted-foreground">{formatAmount(currentFormatter, 0)}</span>
        )}
      </div>

      {/* Secondary amount display - show when different currencies exist */}
      {!tight && !hideSecondaryAmounts && (
        <>
          <SecondaryAmount
            amount={transaction.InflowConverted}
            originalAmount={transaction.InflowNative}
            value={getSecondaryInflow(transaction)}
            transactionCurrencyDisplay={transactionCurrencyDisplay}
            accountLocalizer={accountLocalizer}
            globalLocalizer={globalLocalizer}
            approxPrefix="≈ +"
            className="text-xs text-muted-foreground font-mono"
          />
          <SecondaryAmount
            amount={transaction.OutflowConverted}
            originalAmount={transaction.OutflowNative}
            value={getSecondaryOutflow(transaction)}
            transactionCurrencyDisplay={transactionCurrencyDisplay}
            accountLocalizer={accountLocalizer}
            globalLocalizer={globalLocalizer}
            approxPrefix="≈ -"
            className="text-xs text-muted-foreground font-mono"
          />
        </>
      )}

      {!tight && !hideRunningBalance && balanceValue !== null && (
        <div className="text-xs text-muted-foreground font-mono">
          <Trans>Balance: {formatAmount(currentFormatter, balanceValue)}</Trans>
        </div>
      )}
    </div>
  );
});
