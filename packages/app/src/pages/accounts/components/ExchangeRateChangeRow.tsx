import { Trans, useLingui } from '@lingui/react/macro';
import { useState } from 'react';
import { ArrowDownRight, ArrowUpRight } from 'lucide-react';
import {
  useRevaluationHistory,
  type RevaluationSummary,
} from '@entities/currency/api/useRevaluationSummary';
import { ExchangeDifferenceExplainer } from '@entities/currency/ui/ExchangeDifferenceExplainer';
import { getTodayISO, parseDateKey } from '@shared/lib/date-utils';
import { cn } from '@shared/lib/utils';

interface ExchangeRateChangeRowProps {
  accountId: number;
  summary: RevaluationSummary | undefined;
  /** Whether this account's value changes feed Ready to Assign. */
  onBudget: boolean;
  /** Formats a budget-currency milliunit amount (masking-aware). */
  formatBudgetMilliAmount: (m: number) => string;
  accountCurrency: string;
  budgetCurrency: string;
}

/** How many of the latest changes the detail view lists. */
const RECENT_CHANGES = 8;

/**
 * A read-only row above a foreign-currency account's transactions: the latest
 * change of the account's worth in the budget currency that no transaction
 * explains (an exchange gain or loss, or the day's rate movement). The app
 * keeps one such number per account per day; this shows the newest and opens
 * the explanation with the recent ones.
 */
export function ExchangeRateChangeRow({
  accountId,
  summary,
  onBudget,
  formatBudgetMilliAmount,
  accountCurrency,
  budgetCurrency,
}: ExchangeRateChangeRowProps) {
  const { t, i18n } = useLingui();
  const [open, setOpen] = useState(false);
  const { data: history = [] } = useRevaluationHistory(accountId);
  const changes = history.filter((row) => row.DeltaConverted !== 0);
  const latest = changes.length > 0 ? changes[changes.length - 1] : null;
  if (!latest) return null;

  const today = getTodayISO();
  const dateLabel = (date: string) => {
    if (date === today) return t`Today`;
    const parsed = parseDateKey(date);
    return parsed ? i18n.date(parsed, { dateStyle: 'medium' }) : date;
  };
  // A rate to read, not to compute with: five significant digits.
  const formatRate = (rate: number) => i18n.number(rate, { maximumSignificantDigits: 5 });
  const tone = (amount: number) => (amount >= 0 ? 'text-success' : 'text-destructive');
  const Icon = latest.DeltaConverted >= 0 ? ArrowUpRight : ArrowDownRight;
  const recent = changes.slice(-RECENT_CHANGES).reverse();

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="flex w-full items-center gap-3 rounded-md border border-dashed bg-muted/30 px-3 py-2 text-left text-xs hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        data-testid="exchange-rate-change-row"
      >
        <Icon className={cn('h-4 w-4 shrink-0', tone(latest.DeltaConverted))} />
        <span className="min-w-0 flex-1">
          <span className="font-medium">
            <Trans>Exchange rate change</Trans>
          </span>
          <span className="text-muted-foreground">
            {' · '}
            {dateLabel(latest.Date)}
            {' · '}1 {accountCurrency} = {formatRate(latest.NewRate)} {budgetCurrency}
          </span>
          <span className="block text-muted-foreground">
            <Trans>Not a transaction. Your {accountCurrency} balance did not change.</Trans>
          </span>
        </span>
        <span
          className={cn('shrink-0 font-semibold tabular-nums', tone(latest.DeltaConverted))}
          data-testid="exchange-rate-change-amount"
        >
          {formatBudgetMilliAmount(latest.DeltaConverted)}
        </span>
        <span className="shrink-0 font-medium text-primary">
          <Trans>Why?</Trans>
        </span>
      </button>

      <ExchangeDifferenceExplainer open={open} onOpenChange={setOpen}>
        <div className="space-y-1" data-testid="exchange-rate-change-history">
          <p className="font-medium">
            <Trans>Latest changes in this account</Trans>
          </p>
          <div className="space-y-1 rounded-md border bg-muted/30 p-3 text-xs">
            {recent.map((row) => (
              <div key={row.Date} className="flex items-baseline justify-between gap-3">
                <span className="text-muted-foreground">
                  {dateLabel(row.Date)}
                  {' · '}1 {accountCurrency} = {formatRate(row.NewRate)} {budgetCurrency}
                </span>
                <span className={cn('tabular-nums', tone(row.DeltaConverted))}>
                  {formatBudgetMilliAmount(row.DeltaConverted)}
                </span>
              </div>
            ))}
            {summary && (
              <div className="flex items-baseline justify-between gap-3 border-t pt-1 font-medium">
                <span>
                  <Trans>All time</Trans>
                </span>
                <span className={cn('tabular-nums', tone(summary.total))}>
                  {formatBudgetMilliAmount(summary.total)}
                </span>
              </div>
            )}
          </div>
          <p className="text-xs text-muted-foreground">
            {onBudget
              ? t`This account is in your budget, so these changes count in Ready to Assign.`
              : t`This is a tracking-only account, so these changes affect your net worth, not Ready to Assign.`}
          </p>
        </div>
      </ExchangeDifferenceExplainer>
    </>
  );
}
