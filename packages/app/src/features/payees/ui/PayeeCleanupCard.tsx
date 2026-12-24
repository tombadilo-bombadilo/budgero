import { Plural, Trans, useLingui } from '@lingui/react/macro';
import { plural } from '@lingui/core/macro';
import { useId, useMemo, useState } from 'react';
import { Sparkles } from 'lucide-react';
import { toast } from 'sonner';
import type { PayeeListItem } from '@budgero/core/browser';
import { useMergePayees } from '@entities/payee/api/payee-directory';
import { toastError } from '@shared/lib/errors';
import { Button } from '@shared/ui/button';
import { Card, CardDescription, CardHeader, CardTitle } from '@shared/ui/card';
import { Checkbox } from '@shared/ui/checkbox';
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
import { findSimilarPayees, type SimilarPayeeGroup } from '../lib/similar-payees';

interface PayeeCleanupCardProps {
  budgetId: number;
  payees: PayeeListItem[];
}

/** Offers to merge payees that look like the same merchant; hidden when there are none. */
export function PayeeCleanupCard({ budgetId, payees }: PayeeCleanupCardProps) {
  const groups = useMemo(() => findSimilarPayees(payees), [payees]);
  // The groups as they were on opening: the list refreshes behind the dialog.
  const [reviewing, setReviewing] = useState<SimilarPayeeGroup[] | null>(null);

  return (
    <>
      {groups.length > 0 && (
        <Card>
          <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="space-y-1.5">
              <CardTitle className="flex items-center gap-2">
                <Sparkles className="h-4 w-4" />
                <Trans>Similar payees</Trans>
              </CardTitle>
              <CardDescription>
                <Plural
                  value={groups.length}
                  one="# payee appears under more than one name, for example with a transaction code from your bank."
                  other="# payees appear under more than one name, for example with transaction codes from your bank."
                />
              </CardDescription>
            </div>
            <Button variant="outline" onClick={() => setReviewing(groups)}>
              <Trans>Review and merge</Trans>
            </Button>
          </CardHeader>
        </Card>
      )}
      <Dialog open={reviewing !== null} onOpenChange={(open) => !open && setReviewing(null)}>
        <DialogContent className="flex max-h-[min(90dvh,calc(100dvh-2rem))] flex-col overflow-hidden sm:max-w-xl">
          {reviewing && (
            <PayeeCleanupForm
              budgetId={budgetId}
              payees={payees}
              groups={reviewing}
              onClose={() => setReviewing(null)}
            />
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

interface Choice {
  merge: boolean;
  name: string;
  /** Names left out of the merge. */
  excluded: ReadonlySet<string>;
}

const includedNames = (group: SimilarPayeeGroup, choice: Choice) =>
  group.variants.map((variant) => variant.Name).filter((name) => !choice.excluded.has(name));

/** Ticked, named, and it would change something. */
function changesSomething(group: SimilarPayeeGroup, choice: Choice): boolean {
  const name = choice.name.trim();
  return choice.merge && !!name && includedNames(group, choice).some((variant) => variant !== name);
}

function PayeeCleanupForm({
  budgetId,
  payees,
  groups,
  onClose,
}: PayeeCleanupCardProps & { groups: SimilarPayeeGroup[]; onClose: () => void }) {
  const { t } = useLingui();
  const mergePayees = useMergePayees();
  const selectAllId = useId();
  // Nothing is ticked at first: names can look alike and still be two payees.
  const [choices, setChoices] = useState<Record<string, Choice>>(() =>
    Object.fromEntries(
      groups.map((group) => [
        group.key,
        { merge: false, name: group.suggestedName, excluded: new Set<string>() },
      ])
    )
  );
  const update = (key: string, patch: Partial<Choice>) =>
    setChoices((prev) => ({ ...prev, [key]: { ...prev[key], ...patch } }));

  const allTicked = groups.every((group) => choices[group.key].merge);
  const toMerge = groups.filter((group) => changesSomething(group, choices[group.key]));

  const handleMerge = async () => {
    try {
      await mergePayees.mutateAsync({
        budgetId,
        label: t`Merge payees`,
        merges: toMerge.map((group) => ({
          names: includedNames(group, choices[group.key]),
          into: choices[group.key].name.trim(),
        })),
      });
      toast.success(
        plural(toMerge.length, { one: '# payee cleaned up', other: '# payees cleaned up' }),
        { description: t`Undo brings the old names back.` }
      );
      onClose();
    } catch (error) {
      toastError(t`Could not merge payees`, error);
    }
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          <Trans>Merge similar payees</Trans>
        </DialogTitle>
        <DialogDescription>
          <Trans>
            Tick the groups that are one payee, check the name, and leave out names that don&apos;t
            belong. All their transactions get the new name.
          </Trans>
        </DialogDescription>
      </DialogHeader>

      <Label htmlFor={selectAllId} className="flex items-center gap-2 text-sm font-normal">
        <Checkbox
          id={selectAllId}
          checked={allTicked}
          onCheckedChange={(checked) =>
            setChoices((prev) =>
              Object.fromEntries(
                Object.entries(prev).map(([key, choice]) => [
                  key,
                  { ...choice, merge: checked === true },
                ])
              )
            )
          }
        />
        <Trans>Select all</Trans>
      </Label>

      <ul className="-mx-2 min-h-0 flex-1 space-y-3 overflow-y-auto px-2">
        {groups.map((group) => (
          <PayeeGroupItem
            key={group.key}
            group={group}
            choice={choices[group.key]}
            payees={payees}
            onChange={(patch) => update(group.key, patch)}
          />
        ))}
      </ul>

      <DialogFooter>
        <Button variant="outline" onClick={onClose}>
          <Trans>Cancel</Trans>
        </Button>
        <Button
          onClick={() => void handleMerge()}
          disabled={toMerge.length === 0 || mergePayees.isPending}
        >
          {mergePayees.isPending ? (
            <Trans>Merging...</Trans>
          ) : (
            <Plural value={toMerge.length} one="Merge # group" other="Merge # groups" />
          )}
        </Button>
      </DialogFooter>
    </>
  );
}

interface PayeeGroupItemProps {
  group: SimilarPayeeGroup;
  choice: Choice;
  payees: PayeeListItem[];
  onChange: (patch: Partial<Choice>) => void;
}

function PayeeGroupItem({ group, choice, payees, onChange }: PayeeGroupItemProps) {
  const { t } = useLingui();
  const variantId = useId();
  const target = choice.name.trim().toLowerCase();
  const included = new Set(includedNames(group, choice).map((name) => name.toLowerCase()));
  // Renaming into a payee outside the ticked names merges with that one too.
  const alsoMerges =
    target && !included.has(target)
      ? payees.find((payee) => payee.Name.toLowerCase() === target)?.Name
      : undefined;

  return (
    <li className="space-y-2 rounded-lg border p-3">
      <div className="flex items-center gap-2">
        <Checkbox
          checked={choice.merge}
          aria-label={t`Merge into ${choice.name}`}
          onCheckedChange={(checked) => onChange({ merge: checked === true })}
        />
        <Input
          value={choice.name}
          aria-label={t`New name for ${group.variants[0].Name}`}
          onChange={(event) => onChange({ name: event.target.value })}
          className="h-8 min-w-0 flex-1"
        />
      </div>
      {alsoMerges && (
        <p className="pl-6 text-xs text-amber-700 dark:text-amber-300">
          <Trans>“{alsoMerges}” already exists. These will be merged into it.</Trans>
        </p>
      )}
      <ul className="space-y-1 pl-6">
        {group.variants.map(({ Name, UsageCount }, index) => (
          <li key={Name}>
            <label
              htmlFor={`${variantId}-${index}`}
              className="flex min-w-0 items-center gap-2 text-sm"
            >
              <Checkbox
                id={`${variantId}-${index}`}
                checked={!choice.excluded.has(Name)}
                onCheckedChange={(checked) => {
                  const excluded = new Set(choice.excluded);
                  if (checked === true) excluded.delete(Name);
                  else excluded.add(Name);
                  onChange({ excluded });
                }}
              />
              <span className="min-w-0 flex-1 break-words">{Name}</span>
              <span className="shrink-0 text-xs text-muted-foreground">
                <Plural value={UsageCount} one="# transaction" other="# transactions" />
              </span>
            </label>
          </li>
        ))}
      </ul>
    </li>
  );
}
