import { Trans, useLingui } from '@lingui/react/macro';
import { useState } from 'react';
import { ArrowDownRight, ArrowUpRight, ChevronRight } from 'lucide-react';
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
        className="group flex w-full cursor-pointer flex-col gap-2 rounded-xl border border-dashed border-border/80 bg-card/80 px-3 py-2.5 text-left text-xs transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:grid md:grid-cols-[auto_minmax(0,1fr)_auto_auto] md:items-center md:gap-x-3 md:gap-y-0.5 md:px-4"
        data-testid="exchange-rate-change-row"
      >
        <span className="flex w-full items-start gap-2.5 md:contents">
          <span
            className={cn(
              'mt-0.5 grid size-6 shrink-0 place-items-center rounded-full md:col-start-1 md:row-span-2 md:mt-0 md:size-7',
              latest.DeltaConverted >= 0 ? 'bg-success/10' : 'bg-destructive/10'
            )}
          >
            <Icon
              className={cn('h-3.5 w-3.5 shrink-0 md:h-4 md:w-4', tone(latest.DeltaConverted))}
            />
          </span>
          <span className="min-w-0 flex-1 md:col-start-2 md:row-start-1">
            <span className="block font-semibold text-foreground md:inline">
              <Trans>Exchange rate change</Trans>
            </span>
            <span className="block text-[0.6875rem] text-muted-foreground tabular-nums md:inline md:text-xs">
              <span className="hidden md:inline">{' · '}</span>
              {dateLabel(latest.Date)}
              {' · '}1 {accountCurrency} = {formatRate(latest.NewRate)} {budgetCurrency}
            </span>
          </span>
          <span
            className={cn(
              'shrink-0 font-semibold font-mono tabular-nums md:col-start-3 md:row-span-2 md:text-sm',
              tone(latest.DeltaConverted)
            )}
            data-testid="exchange-rate-change-amount"
          >
            {formatBudgetMilliAmount(latest.DeltaConverted)}
          </span>
        </span>
        <span className="flex w-full items-center justify-between gap-3 border-t border-border/50 pt-1.5 md:contents">
          <span className="min-w-0 flex-1 text-[0.6875rem] leading-snug text-muted-foreground md:col-start-2 md:row-start-2 md:text-xs">
            <Trans>Not a transaction. Your {accountCurrency} balance did not change.</Trans>
          </span>
          <span className="inline-flex shrink-0 items-center gap-0.5 font-medium text-primary transition-colors group-hover:text-primary/80 md:col-start-4 md:row-span-2">
            <Trans>Why?</Trans>
            <ChevronRight className="h-3.5 w-3.5" aria-hidden />
          </span>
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
                <span className="min-w-0 text-muted-foreground">
                  {dateLabel(row.Date)}
                  {' · '}1 {accountCurrency} = {formatRate(row.NewRate)} {budgetCurrency}
                </span>
                <span className={cn('shrink-0 tabular-nums', tone(row.DeltaConverted))}>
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
