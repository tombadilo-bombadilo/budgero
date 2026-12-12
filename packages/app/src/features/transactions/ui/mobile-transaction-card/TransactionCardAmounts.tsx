import { Trans } from '@lingui/react/macro';
import React from 'react';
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
    <div className="min-w-0 text-right tabular-nums [overflow-wrap:anywhere]">
      {/* Primary amount display */}
      <div className="text-[0.8125rem] font-semibold min-[1900px]:text-sm">
        {primaryInflow > 0 ? (
          <span className="text-success">+{formatAmount(currentFormatter, primaryInflow)}</span>
        ) : primaryOutflow > 0 ? (
          <span className="text-destructive">
            -{formatAmount(currentFormatter, primaryOutflow)}
          </span>
        ) : (
          <span className="text-muted-foreground">{formatAmount(currentFormatter, 0)}</span>
        )}
      </div>

      {/* Secondary amount display - show when different currencies exist */}
      {!hideSecondaryAmounts && (
        <>
          <SecondaryAmount
            amount={transaction.InflowConverted}
            originalAmount={transaction.InflowNative}
            value={getSecondaryInflow(transaction)}
            transactionCurrencyDisplay={transactionCurrencyDisplay}
            accountLocalizer={accountLocalizer}
            globalLocalizer={globalLocalizer}
            approxPrefix="≈ +"
            className="text-[0.6875rem] text-muted-foreground"
          />
          <SecondaryAmount
            amount={transaction.OutflowConverted}
            originalAmount={transaction.OutflowNative}
            value={getSecondaryOutflow(transaction)}
            transactionCurrencyDisplay={transactionCurrencyDisplay}
            accountLocalizer={accountLocalizer}
            globalLocalizer={globalLocalizer}
            approxPrefix="≈ -"
            className="text-[0.6875rem] text-muted-foreground"
          />
        </>
      )}

      {!hideRunningBalance && balanceValue !== null && (
        <div className="text-[0.6875rem] text-muted-foreground">
          <Trans>Balance: {formatAmount(currentFormatter, balanceValue)}</Trans>
        </div>
      )}
    </div>
  );
});
