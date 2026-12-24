import { cn } from '@shared/lib/utils';
import type { BudgetRow } from '@features/budget-planning/lib/budget-transforms';
import { getStatusColor, getStatusDotClasses } from './category-row.utils';

interface GoalProgressBarProps {
  row: Pick<BudgetRow, 'name' | 'available' | 'goalStatus'>;
  /** 0–100. */
  percent: number;
  className?: string;
}

/** The thin goal bar with its percentage, shown under a category's name. */
export function GoalProgressBar({ row, percent, className }: GoalProgressBarProps) {
  const color = getStatusColor({ available: row.available, goalStatus: row.goalStatus });
  return (
    <span className={cn('flex items-center gap-1.5', className)}>
      <span
        role="progressbar"
        aria-label={row.name}
        aria-valuenow={Math.round(percent)}
        className="h-1 min-w-0 max-w-24 flex-1 overflow-hidden rounded-full bg-muted"
      >
        <span
          className={cn(
            'block h-full origin-left rounded-full motion-safe:starting:scale-x-0 motion-safe:transition-transform motion-safe:duration-500 motion-safe:ease-out',
            color === 'muted' ? 'bg-primary' : getStatusDotClasses(color)
          )}
          style={{ transform: `scaleX(${percent / 100})` }}
        />
      </span>
      <span className="text-[0.625rem] leading-3 text-muted-foreground tabular-nums">
        {Math.round(percent)}%
      </span>
    </span>
  );
}
