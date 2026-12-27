import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import React from 'react';
import { ChevronRight } from 'lucide-react';
import { PayoffPlanSheet } from '@features/debt/ui/PayoffPlanSheet';
import { computePayoffDate, parseDateKey } from '@shared/lib/date-utils';
import { formatDate } from '@shared/lib/date-format';
import { simulatePayoffSummary } from '@shared/lib/debt/payoff-schedule';
import { roundMilli } from '@shared/lib/currency/round-amount';
import { formatMilli } from '@shared/lib/currency/milli';
import { cn } from '@shared/lib/utils';
import type { InterestRateEntry } from '@budgero/core/browser';
import { projectionMonthlyRate } from '@features/debt/lib/rate-schedule';
import { RateChangeHint } from '@features/debt/ui/RateChangeHint';

// Money props/state are in milliunit space (possibly non-integer floats after
// display-currency conversion); interest math stays float and results round
// back via roundMilli at the display/branding boundary.
type PayoffSimulatorProps = {
  outstanding: number; // remaining principal in milliunits (positive)
  apr?: number; // annual percent in effect today, optional
  aprSchedule?: InterestRateEntry[]; // dated rate changes; future ones feed the projection
  nextAprChange?: InterestRateEntry; // the next scheduled change, for the hint
  minPayment?: number; // suggested minimum, milliunits
  formatter: Intl.NumberFormat; // decimal currency formatter
  initial?: number; // optional initial payment, milliunits
  maxBound?: number; // optional upper bound, milliunits
  className?: string; // extra classes for the row button: padding comes from the caller
};

// Label/value scale follows the account header stats (MobileRegisterSummary / FlowStat):
// mobile uses stacked 11px labels with semibold values; desktop uses a single inline row.
const LABEL_CLASS = 'text-[0.6875rem] md:text-xs text-muted-foreground';
const VALUE_CLASS = 'text-xs md:text-sm font-semibold font-mono tabular-nums text-foreground';

function RowStat({
  label,
  value,
  alignRightOnMobile = false,
  className,
}: {
  label: React.ReactNode;
  value: React.ReactNode;
  alignRightOnMobile?: boolean;
  className?: string;
}) {
  return (
    <span
      className={cn(
        'flex flex-col gap-0.5 md:inline-flex md:flex-row md:items-baseline md:gap-1.5',
        alignRightOnMobile && 'items-end text-right md:items-baseline md:text-left',
        className
      )}
    >
      <span className={LABEL_CLASS}>{label}</span>
      <span className={VALUE_CLASS}>{value}</span>
    </span>
  );
}

/**
 * Compact payoff summary for a liability account: one clickable row with the
 * monthly payment, payoff date and interest from now. Clicking it opens the
 * Payment Plan drawer (PayoffPlanSheet); the payment tried there flows back
 * into the row. The next scheduled rate change, if any, is a muted second
 * line inside the same button.
 */
export function PayoffSimulator({
  outstanding,
  apr,
  aprSchedule,
  nextAprChange,
  minPayment,
  formatter,
  initial,
  maxBound,
  className,
}: PayoffSimulatorProps) {
  const { t } = useLingui();

  const rMonthly = apr ? apr / 100 / 12 : 0;
  // Month-by-month rates when a change is scheduled; else the single rate.
  const projectionRate = React.useMemo(
    () => projectionMonthlyRate(apr, aprSchedule),
    [apr, aprSchedule]
  );
  const suggestedMin = (() => {
    const interestOnly = rMonthly > 0 ? outstanding * rMonthly : 0;
    // At least one currency unit (1_000 milliunits)
    const floor = Math.max(1_000, roundMilli(interestOnly + outstanding * 0.01));
    return Math.max(minPayment || 0, floor, 10_000); // ensure a sensible minimum suggestion (10 currency units in milli)
  })();
  const paymentMin = 1_000; // one currency unit in milli, same floor as the plan's slider
  const maxPayment = Math.max(maxBound ?? 0, outstanding); // cap upper bound sensibly (one-shot payment)

  const initialPayment = Math.min(Math.max(initial ?? suggestedMin, paymentMin), maxPayment);
  // Null until a payment is tried in the drawer, so the row follows the account's own payment.
  const [triedPayment, setTriedPayment] = React.useState<number | null>(null);
  const payment = triedPayment ?? initialPayment;

  const sim = React.useMemo(
    () => simulatePayoffSummary(outstanding, projectionRate, payment),
    [outstanding, projectionRate, payment]
  );
  const payoffDate = React.useMemo(() => computePayoffDate(sim.months), [sim.months]);
  const payoffMonth = React.useMemo(() => {
    const d = payoffDate ? parseDateKey(payoffDate) : null;
    return d ? formatDate(d, 'MMM yyyy') : null;
  }, [payoffDate]);

  const formattedPayment = formatMilli(formatter, roundMilli(payment));
  const { months } = sim;

  return (
    <PayoffPlanSheet
      trigger={
        <button
          type="button"
          aria-haspopup="dialog"
          className={cn(
            'group flex w-full cursor-pointer flex-col gap-2 md:gap-0.5 rounded-md text-left transition-colors',
            'hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
            className
          )}
        >
          <span className="flex w-full flex-col gap-2 md:flex-row md:flex-wrap md:items-baseline md:gap-x-5 md:gap-y-1">
            <span className="flex items-center justify-between gap-2 md:contents">
              <span className="text-xs md:text-sm font-semibold text-foreground md:order-1">
                <Trans>Payoff plan</Trans>
              </span>
              <span className="inline-flex items-center gap-0.5 self-center text-xs font-medium text-primary md:order-5 md:ml-auto transition-colors group-hover:text-primary/80">
                <Trans>Adjust</Trans>
                <ChevronRight className="h-3.5 w-3.5" aria-hidden />
              </span>
            </span>
            <span className="grid grid-cols-2 gap-x-3 gap-y-2 border-t border-border/50 pt-2 tabular-nums [overflow-wrap:anywhere] md:contents">
              <RowStat
                className="md:order-2"
                label={<Trans>Monthly payment</Trans>}
                value={t`${formattedPayment}/mo`}
              />
              {months === null ? (
                <span className="flex items-end justify-end text-xs font-medium text-destructive md:order-3 md:inline md:font-normal">
                  {t`Payment too low`}
                </span>
              ) : (
                <>
                  {sim.interestPaid !== undefined && (
                    <RowStat
                      alignRightOnMobile
                      className="md:order-4"
                      label={<Trans>Interest (from now)</Trans>}
                      value={formatMilli(formatter, roundMilli(sim.interestPaid))}
                    />
                  )}
                  <RowStat
                    alignRightOnMobile={sim.interestPaid === undefined}
                    className={cn(sim.interestPaid !== undefined && 'col-span-2', 'md:order-3')}
                    label={<Trans>Payoff date</Trans>}
                    value={
                      payoffMonth
                        ? `${payoffMonth} · ${plural(months, { one: '# month', other: '# months' })}`
                        : '—'
                    }
                  />
                </>
              )}
            </span>
          </span>
          <RateChangeHint
            next={nextAprChange}
            className="border-t border-border/50 pt-1.5 text-[0.6875rem] md:border-0 md:pt-0 md:text-xs"
          />
        </button>
      }
      outstanding={outstanding}
      apr={apr}
      aprSchedule={aprSchedule}
      nextAprChange={nextAprChange}
      formatter={formatter}
      initialPayment={payment}
      onPaymentChange={setTriedPayment}
      suggestedMin={suggestedMin}
      maxPayment={maxPayment}
    />
  );
}
