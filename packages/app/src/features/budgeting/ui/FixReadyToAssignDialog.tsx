import { Trans, useLingui } from '@lingui/react/macro';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import type { GetMonthlyBudgetRow } from '@budgero/core/browser';
import {
  useBatchUpsertAssignments,
  useFutureOverspendingCheck,
} from '@entities/budget/api/useMonthlyBudget';
import { useFormatMaskedMilli } from '@features/budget-planning/lib/useFormatMaskedMilli';
import {
  FutureOverspendingWarning,
  type FutureOverspendingMonth,
} from '@features/budget-planning/ui/FutureOverspendingWarning';
import { asMilli } from '@shared/lib/currency/milli';
import { formatMonthLabel } from '@shared/lib/date-utils';
import { cn } from '@shared/lib/utils';
import { Button } from '@shared/ui/button';
import { CalculatorCell } from '@shared/ui/calculator-cell';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@shared/ui/dialog';
import {
  fillAmount,
  takeBackAssignments,
  takeBackCandidates,
  totalTaken,
  type TakenByCategory,
} from '../lib/take-back';

interface FixReadyToAssignProps {
  /** Milliunits; the button shows only while it is negative (more assigned than there is). */
  readyToAssign: number;
  rows: GetMonthlyBudgetRow[];
  month: string;
  budgetId: number;
  localizer: Intl.NumberFormat;
}

/** "Fix it" next to a negative Ready to Assign: pick the categories to take money back from. */
export function FixReadyToAssign(props: FixReadyToAssignProps) {
  const [open, setOpen] = useState(false);
  // Saving brings the amount to zero at once: stay mounted until the dialog has closed.
  const negative = props.readyToAssign < 0;
  return (
    <>
      {negative && (
        <Button size="sm" variant="destructive" onClick={() => setOpen(true)}>
          <Trans>Fix it</Trans>
        </Button>
      )}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="flex max-h-[min(90dvh,calc(100dvh-2rem))] flex-col overflow-hidden">
          <TakeBackForm {...props} onClose={() => setOpen(false)} />
        </DialogContent>
      </Dialog>
    </>
  );
}

function TakeBackForm({
  readyToAssign,
  rows,
  month,
  budgetId,
  localizer,
  onClose,
}: FixReadyToAssignProps & { onClose: () => void }) {
  const { t } = useLingui();
  const formatAmount = useFormatMaskedMilli(localizer);
  const { checkOverspending } = useFutureOverspendingCheck();
  const save = useBatchUpsertAssignments();
  // The list and the shortfall as they were on opening: saving updates both
  // while the dialog is still closing.
  const [start] = useState(() => ({ readyToAssign, candidates: takeBackCandidates(rows) }));
  const [taken, setTaken] = useState<TakenByCategory>({});
  const [laterMonths, setLaterMonths] = useState<FutureOverspendingMonth[]>([]);

  const groups = useMemo(() => {
    const byGroup = new Map<number, { name: string; rows: GetMonthlyBudgetRow[] }>();
    for (const row of start.candidates) {
      const group = byGroup.get(row.CategoryGroupID) ?? { name: row.CategoryGroup, rows: [] };
      group.rows.push(row);
      byGroup.set(row.CategoryGroupID, group);
    }
    return [...byGroup.entries()];
  }, [start]);

  const total = totalTaken(taken);
  const after = start.readyToAssign + total;
  const holds = start.candidates.reduce((sum, row) => sum + row.Available, 0);
  const notEnough = holds < -start.readyToAssign;
  const setAmount = (row: GetMonthlyBudgetRow, amount: number) =>
    setTaken((prev) => ({
      ...prev,
      [row.CategoryID]: Math.min(row.Available, Math.max(0, amount)),
    }));

  const takeBack = async () => {
    const assignments = takeBackAssignments(start.candidates, taken, month, budgetId);
    try {
      await save.mutateAsync(assignments);
      toast.success(t`Money taken back`, {
        description: t`Ready to Assign is now ${formatAmount(after)}.`,
      });
      onClose();
    } catch {
      toast.error(t`Move failed`, { description: t`Please try again.` });
    }
  };

  const handleSave = () => {
    const affected = start.candidates.flatMap((row) =>
      checkOverspending(row.CategoryID, taken[row.CategoryID] ?? 0, month, budgetId).map(
        (later) => ({ ...later, category: row.Category })
      )
    );
    if (affected.length > 0) setLaterMonths(affected);
    else void takeBack();
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          <Trans>You assigned more than you have</Trans>
        </DialogTitle>
        <DialogDescription>
          <Trans>
            Take {formatAmount(-start.readyToAssign)} back from your categories. Click a category to
            take what is missing, or type an amount.
          </Trans>
        </DialogDescription>
      </DialogHeader>

      <div
        className="flex items-baseline justify-between gap-3 rounded-md bg-muted/50 px-3 py-2 text-sm"
        aria-live="polite"
      >
        <span>
          <Trans>Ready to Assign after this</Trans>
        </span>
        <span
          className={cn(
            'font-mono font-semibold tabular-nums',
            after < 0 && 'text-red-600 dark:text-red-400'
          )}
          data-testid="fix-rta-after"
        >
          {formatAmount(after)}
        </span>
      </div>
      {notEnough && (
        <p className="text-sm text-muted-foreground">
          <Trans>
            Your categories hold {formatAmount(holds)}, which is not enough. The rest needs new
            income or an account balance that is missing.
          </Trans>
        </p>
      )}

      <div className="-mx-2 min-h-0 flex-1 space-y-3 overflow-y-auto px-2">
        {groups.map(([groupId, group]) => (
          <div key={groupId}>
            <p className="pb-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
              {group.name}
            </p>
            <ul className="divide-y divide-border/50">
              {group.rows.map((row) => {
                const amount = taken[row.CategoryID] ?? 0;
                return (
                  <li key={row.CategoryID} className="flex items-center gap-2 py-1">
                    <button
                      type="button"
                      aria-pressed={amount > 0}
                      className={cn(
                        'min-w-0 flex-1 rounded-md px-2 py-1 text-left hover:bg-muted/60',
                        amount > 0 && 'bg-primary/10'
                      )}
                      onClick={() =>
                        setAmount(
                          row,
                          amount > 0 ? 0 : fillAmount(row.Available, start.readyToAssign, taken)
                        )
                      }
                    >
                      <span className="block truncate text-sm font-medium">{row.Category}</span>
                      <span className="block text-xs text-muted-foreground">
                        <Trans>Available: {formatAmount(row.Available)}</Trans>
                      </span>
                    </button>
                    <div className="w-28 shrink-0">
                      <CalculatorCell
                        value={asMilli(amount)}
                        onCommit={(value) => setAmount(row, value)}
                        formatter={localizer.format}
                        localizer={localizer}
                        inputAlign="right"
                        placeholder="0"
                        useFormatterForDisplay
                        editOnFocus={false}
                        displayClassName="h-9 flex items-center justify-end rounded-md border border-input bg-background px-3 text-sm"
                        inputClassName="h-9 text-right"
                        data-testid={`take-back-${row.CategoryID}`}
                      />
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>

      <DialogFooter>
        <Button variant="outline" onClick={onClose}>
          <Trans>Cancel</Trans>
        </Button>
        <Button onClick={handleSave} disabled={total === 0 || save.isPending}>
          <Trans>Take back {formatAmount(total)}</Trans>
        </Button>
      </DialogFooter>

      <FutureOverspendingWarning
        open={laterMonths.length > 0}
        onOpenChange={(open) => !open && setLaterMonths([])}
        affectedMonths={laterMonths}
        onConfirm={takeBack}
        formatAmount={formatAmount}
        formatMonth={formatMonthLabel}
      />
    </>
  );
}
