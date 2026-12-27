import { Plural, Trans, useLingui } from '@lingui/react/macro';
import { useId, useState, type FormEvent } from 'react';
import { Merge } from 'lucide-react';
import { toast } from 'sonner';
import type { PayeeListItem } from '@budgero/core/browser';
import { useMergePayees } from '@entities/payee/api/payee-directory';
import { toastError } from '@shared/lib/errors';
import { Button } from '@shared/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@shared/ui/dialog';
import { Input } from '@shared/ui/input';
import { Label } from '@shared/ui/label';
import { findPayeeOutside, suggestPayeeName } from '../lib/similar-payees';

interface MergePayeesButtonProps {
  budgetId: number;
  /** The payees picked in the list. */
  selected: PayeeListItem[];
  payees: PayeeListItem[];
  onMerged: () => void;
}

/** Merges the selected payees into one, under a name the user gives. */
export function MergePayeesButton({
  budgetId,
  selected,
  payees,
  onMerged,
}: MergePayeesButtonProps) {
  // The selection as it was on opening: the list refreshes behind the dialog.
  const [merging, setMerging] = useState<PayeeListItem[] | null>(null);

  return (
    <>
      {selected.length > 1 && (
        <Button size="sm" onClick={() => setMerging(selected)}>
          <Merge className="h-4 w-4" />
          <span className="ml-1">
            <Plural value={selected.length} one="Merge # payee" other="Merge # payees" />
          </span>
        </Button>
      )}
      <Dialog open={merging !== null} onOpenChange={(open) => !open && setMerging(null)}>
        <DialogContent className="flex max-h-[min(90dvh,calc(100dvh-2rem))] flex-col overflow-hidden sm:max-w-md">
          {merging && (
            <MergePayeesForm
              budgetId={budgetId}
              selected={merging}
              payees={payees}
              onClose={() => setMerging(null)}
              onMerged={onMerged}
            />
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

function MergePayeesForm({
  budgetId,
  selected,
  payees,
  onClose,
  onMerged,
}: MergePayeesButtonProps & { onClose: () => void }) {
  const { t } = useLingui();
  const mergePayees = useMergePayees();
  const nameId = useId();
  const [draft, setDraft] = useState(() => suggestPayeeName(selected));
  const name = draft.trim();
  const names = selected.map((payee) => payee.Name);
  const alsoMerges = findPayeeOutside(payees, names, name);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!name || mergePayees.isPending) return;
    try {
      await mergePayees.mutateAsync({
        budgetId,
        label: t`Merge payees`,
        merges: [{ names, into: name }],
      });
      toast.success(t`Payees merged into “${name}”`, {
        description: t`Undo brings the old names back.`,
      });
      onClose();
      onMerged();
    } catch (error) {
      toastError(t`Could not merge payees`, error);
    }
  };

  return (
    <form onSubmit={(event) => void handleSubmit(event)} className="flex min-h-0 flex-col gap-4">
      <DialogHeader>
        <DialogTitle>
          <Trans>Merge payees</Trans>
        </DialogTitle>
        <DialogDescription>
          <Trans>All transactions of these payees get the new name.</Trans>
        </DialogDescription>
      </DialogHeader>

      <div className="space-y-2">
        <Label htmlFor={nameId}>
          <Trans>New payee name</Trans>
        </Label>
        <Input
          id={nameId}
          value={draft}
          autoFocus
          onFocus={(event) => event.target.select()}
          onChange={(event) => setDraft(event.target.value)}
        />
        {alsoMerges && (
          <p className="text-xs text-amber-700 dark:text-amber-300">
            <Trans>“{alsoMerges}” already exists. These will be merged into it.</Trans>
          </p>
        )}
      </div>

      <ul className="min-h-0 flex-1 space-y-1 overflow-y-auto rounded-lg border p-3">
        {selected.map(({ Name, UsageCount }) => (
          <li key={Name} className="flex min-w-0 items-center gap-2 text-sm">
            <span className="min-w-0 flex-1 break-words">{Name}</span>
            <span className="shrink-0 text-xs text-muted-foreground">
              <Plural value={UsageCount} one="# transaction" other="# transactions" />
            </span>
          </li>
        ))}
      </ul>

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          <Trans>Cancel</Trans>
        </Button>
        <Button type="submit" disabled={!name || mergePayees.isPending}>
          {mergePayees.isPending ? <Trans>Merging...</Trans> : <Trans>Merge</Trans>}
        </Button>
      </DialogFooter>
    </form>
  );
}
