import { Plural, Trans } from '@lingui/react/macro';
import { memo } from 'react';
import { cn } from '@shared/lib/utils';
import { formatMonthLabel } from '@shared/lib/date-utils';
import { asMilli, formatMilli } from '@shared/lib/currency/milli';
import type { CategoryHeaderProps } from './types';

export const CategoryHeader = memo(function CategoryHeader({
  selectedCategory,
  currentMonth,
  loading,
  totalSpent,
  goalStatus,
  dailyAllowance,
  globalLocalizer,
}: CategoryHeaderProps) {
  return (
    <section className="overflow-hidden rounded-xl border border-border/60 bg-card px-3.5 py-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="truncate text-base font-semibold tracking-tight">
          {selectedCategory?.name}
        </h3>
        <span className="whitespace-nowrap rounded-md border border-border/50 bg-muted/50 px-2 py-0.5 text-[0.6875rem] font-medium text-muted-foreground">
          {formatMonthLabel(currentMonth)}
        </span>
      </div>

      {!loading && (
        <div className="mt-2 min-w-0">
          {/* The total takes the full row and wraps as a last resort: money is never truncated. */}
          <div
            data-testid="spending-total"
            className="text-xl sm:text-2xl font-bold leading-tight tracking-tight tabular-nums break-words [overflow-wrap:anywhere]"
          >
            {formatMilli(globalLocalizer, asMilli(Math.abs(totalSpent)))}
          </div>
          <div className="mt-1 flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
            <span className="text-[0.6875rem] text-muted-foreground">
              <Trans>Total Spent</Trans>
            </span>
            {goalStatus && (
              <span
                className={cn(
                  'rounded-full border px-2 py-0.5 text-[0.6875rem] font-medium tabular-nums whitespace-nowrap',
                  goalStatus.isOver
                    ? 'border-destructive/30 bg-destructive/10 text-destructive'
                    : 'border-primary/25 bg-primary/10 text-primary'
                )}
              >
                <Trans>{goalStatus.percentage}% of goal</Trans>
              </span>
            )}
          </div>
          {goalStatus?.isOver && (
            <div
              data-testid="spending-goal-detail"
              className="mt-1.5 border-t border-border/50 pt-1.5 text-[0.6875rem] text-destructive tabular-nums break-words [overflow-wrap:anywhere]"
            >
              <Trans>
                Over by {formatMilli(globalLocalizer, asMilli(0 - goalStatus.remaining))}
              </Trans>
            </div>
          )}
          {goalStatus && !goalStatus.isOver && dailyAllowance && dailyAllowance.remaining > 0 && (
            <div
              data-testid="spending-goal-detail"
              className="mt-1.5 border-t border-border/50 pt-1.5 text-[0.6875rem] text-muted-foreground tabular-nums break-words [overflow-wrap:anywhere]"
            >
              <Plural
                value={dailyAllowance.daysLeft}
                one={`${formatMilli(globalLocalizer, dailyAllowance.perDay)}/day left · # day`}
                other={`${formatMilli(globalLocalizer, dailyAllowance.perDay)}/day left · # days`}
              />
            </div>
          )}
        </div>
      )}
    </section>
  );
});
