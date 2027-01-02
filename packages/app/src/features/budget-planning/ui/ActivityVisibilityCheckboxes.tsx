import { Trans } from '@lingui/react/macro';
import { Checkbox } from '@shared/ui/checkbox';
import { Label } from '@shared/ui/label';
import { cn } from '@shared/lib/utils';
import { useActivityVisibilityOptions } from '../lib/useActivityVisibilityOptions';

interface ActivityVisibilityCheckboxesProps {
  className?: string;
}

/**
 * Shared synced checkboxes for toggling future scheduled and future recurrent
 * transactions across the Budget Table, Spending Chart, and Dashboard cards.
 */
export function ActivityVisibilityCheckboxes({ className }: ActivityVisibilityCheckboxesProps) {
  const {
    includeScheduledTransactions,
    setIncludeScheduledTransactions,
    includeRecurrentTransactions,
    setIncludeRecurrentTransactions,
  } = useActivityVisibilityOptions();

  return (
    <div className={cn('flex flex-wrap items-center gap-3', className)}>
      <Label className="flex cursor-pointer items-center gap-1.5 text-xs font-normal text-muted-foreground">
        <Checkbox
          checked={includeScheduledTransactions}
          onCheckedChange={(checked) => setIncludeScheduledTransactions(checked === true)}
        />
        <Trans>Include Scheduled transactions</Trans>
      </Label>
      <Label className="flex cursor-pointer items-center gap-1.5 text-xs font-normal text-muted-foreground">
        <Checkbox
          checked={includeRecurrentTransactions}
          onCheckedChange={(checked) => setIncludeRecurrentTransactions(checked === true)}
        />
        <Trans>Include Recurrent transactions</Trans>
      </Label>
    </div>
  );
}
