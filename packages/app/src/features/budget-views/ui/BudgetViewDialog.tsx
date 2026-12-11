import { Trans, useLingui } from '@lingui/react/macro';
import { useMemo, useState, type FormEvent } from 'react';
import { Search, Trash2 } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@shared/ui/dialog';
import { Button } from '@shared/ui/button';
import { Input } from '@shared/ui/input';
import { Label } from '@shared/ui/label';
import { Checkbox } from '@shared/ui/checkbox';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@shared/ui/select';
import {
  BUDGET_VIEW_CONDITIONS,
  BUDGET_VIEW_NAME_MAX,
  isBudgetViewCondition,
  newBudgetViewId,
  type BudgetViewCondition,
  type SavedBudgetView,
} from '@features/budget-views/lib/budget-views';
import { useBudgetViewConditionLabels } from '@features/budget-views/ui/condition-labels';

export interface BudgetViewGroupOption {
  id: number;
  name: string;
  categories: { id: number; name: string }[];
}

interface BudgetViewDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The view to edit; null makes a new one. */
  view: SavedBudgetView | null;
  /** Starting condition of a new view (the view open in the table). */
  initialCondition?: BudgetViewCondition;
  groups: BudgetViewGroupOption[];
  onSave: (view: SavedBudgetView) => void | Promise<void>;
  onDelete?: (view: SavedBudgetView) => void | Promise<void>;
}

/** Create or edit a saved budget view. Mounted per open, so it starts from `view`. */
export function BudgetViewDialog(props: BudgetViewDialogProps) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      {props.open ? <BudgetViewForm {...props} /> : null}
    </Dialog>
  );
}

function BudgetViewForm({
  onOpenChange,
  view,
  initialCondition = 'all',
  groups,
  onSave,
  onDelete,
}: BudgetViewDialogProps) {
  const { t } = useLingui();
  const labels = useBudgetViewConditionLabels();
  const [name, setName] = useState(view?.name ?? '');
  const [condition, setCondition] = useState<BudgetViewCondition>(
    view?.condition ?? initialCondition
  );
  const [groupIds, setGroupIds] = useState<Set<number>>(() => new Set(view?.groupIds ?? []));
  const [categoryIds, setCategoryIds] = useState<Set<number>>(
    () => new Set(view?.categoryIds ?? [])
  );
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const visibleGroups = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return groups;
    return groups
      .map((group) =>
        group.name.toLowerCase().includes(q)
          ? group
          : {
              ...group,
              categories: group.categories.filter((c) => c.name.toLowerCase().includes(q)),
            }
      )
      .filter((group) => group.categories.length > 0 || group.name.toLowerCase().includes(q));
  }, [groups, query]);

  const toggleGroup = (group: BudgetViewGroupOption, checked: boolean) => {
    setGroupIds((prev) => {
      const next = new Set(prev);
      if (checked) next.add(group.id);
      else next.delete(group.id);
      return next;
    });
    // The whole group is chosen (or cleared): its single picks are not needed.
    setCategoryIds((prev) => {
      const next = new Set(prev);
      for (const c of group.categories) next.delete(c.id);
      return next;
    });
  };

  const toggleCategory = (group: BudgetViewGroupOption, categoryId: number, checked: boolean) => {
    if (groupIds.has(group.id)) {
      // Unticking one category of a chosen group: keep the rest as single picks.
      if (checked) return;
      setGroupIds((prev) => {
        const next = new Set(prev);
        next.delete(group.id);
        return next;
      });
      setCategoryIds((prev) => {
        const next = new Set(prev);
        for (const c of group.categories) if (c.id !== categoryId) next.add(c.id);
        return next;
      });
      return;
    }
    setCategoryIds((prev) => {
      const next = new Set(prev);
      if (checked) next.add(categoryId);
      else next.delete(categoryId);
      return next;
    });
  };

  const chosenCount = groupIds.size + categoryIds.size;
  const trimmed = name.trim();

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!trimmed || busy) return;
    setBusy(true);
    try {
      await onSave({
        id: view?.id ?? newBudgetViewId(),
        name: trimmed.slice(0, BUDGET_VIEW_NAME_MAX),
        condition,
        groupIds: [...groupIds],
        categoryIds: [...categoryIds],
        createdAt: view?.createdAt ?? Date.now(),
      });
      onOpenChange(false);
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!view || !onDelete || busy) return;
    setBusy(true);
    try {
      await onDelete(view);
      onOpenChange(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <DialogContent className="sm:max-w-lg">
      <form onSubmit={(e) => void submit(e)} className="flex max-h-[80vh] flex-col gap-4">
        <DialogHeader>
          <DialogTitle>{view ? <Trans>Edit view</Trans> : <Trans>New view</Trans>}</DialogTitle>
          <DialogDescription>
            <Trans>
              Choose which categories the budget shows. Everyone in this budget can use the view.
            </Trans>
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-1.5">
          <Label htmlFor="budget-view-name">
            <Trans>Name</Trans>
          </Label>
          <Input
            id="budget-view-name"
            value={name}
            maxLength={BUDGET_VIEW_NAME_MAX}
            onChange={(e) => setName(e.target.value)}
            placeholder={t`e.g. Bills, Kids, This month's focus`}
            autoFocus
          />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="budget-view-condition">
            <Trans>Show</Trans>
          </Label>
          <Select
            value={condition}
            onValueChange={(value) => {
              if (isBudgetViewCondition(value)) setCondition(value);
            }}
          >
            <SelectTrigger id="budget-view-condition" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {BUDGET_VIEW_CONDITIONS.map((c) => (
                <SelectItem key={c} value={c}>
                  {c === 'all' ? t`Every chosen category` : labels[c].name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">
            {condition === 'all'
              ? t`No condition: chosen categories always show.`
              : labels[condition].hint}
          </p>
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-1.5">
          <div className="flex items-baseline justify-between gap-2">
            <Label>
              <Trans>Groups and categories</Trans>
            </Label>
            <span className="text-xs text-muted-foreground">
              {chosenCount === 0 ? (
                <Trans>None chosen: all categories</Trans>
              ) : (
                <Trans>{chosenCount} chosen</Trans>
              )}
            </span>
          </div>
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t`Find a group or category`}
              className="h-8 pl-8 text-sm"
              aria-label={t`Find a group or category`}
            />
          </div>
          <div
            className="min-h-[8rem] flex-1 overflow-y-auto rounded-md border border-border/70 p-1"
            data-testid="budget-view-categories"
          >
            {visibleGroups.length === 0 ? (
              <p className="px-2 py-3 text-sm text-muted-foreground">
                <Trans>No matching groups or categories.</Trans>
              </p>
            ) : (
              visibleGroups.map((group) => {
                const groupChecked = groupIds.has(group.id);
                const someChecked =
                  !groupChecked && group.categories.some((c) => categoryIds.has(c.id));
                return (
                  <div key={group.id} className="py-0.5">
                    <div className="flex items-center gap-2 rounded px-2 py-1 text-sm font-medium hover:bg-muted/60">
                      <Checkbox
                        id={`budget-view-group-${group.id}`}
                        checked={groupChecked ? true : someChecked ? 'indeterminate' : false}
                        onCheckedChange={(checked) => toggleGroup(group, checked === true)}
                        aria-label={t`Group ${group.name}`}
                      />
                      <label
                        htmlFor={`budget-view-group-${group.id}`}
                        className="flex-1 cursor-pointer truncate"
                      >
                        {group.name}
                      </label>
                    </div>
                    {group.categories.map((category) => (
                      <div
                        key={category.id}
                        className="ml-6 flex items-center gap-2 rounded px-2 py-1 text-sm hover:bg-muted/60"
                      >
                        <Checkbox
                          id={`budget-view-category-${category.id}`}
                          checked={groupChecked || categoryIds.has(category.id)}
                          onCheckedChange={(checked) =>
                            toggleCategory(group, category.id, checked === true)
                          }
                        />
                        <label
                          htmlFor={`budget-view-category-${category.id}`}
                          className="flex-1 cursor-pointer truncate"
                        >
                          {category.name}
                        </label>
                      </div>
                    ))}
                  </div>
                );
              })
            )}
          </div>
          <p className="text-xs text-muted-foreground">
            <Trans>A ticked group also shows categories you add to it later.</Trans>
          </p>
        </div>

        <DialogFooter className="gap-2 sm:justify-between">
          {view && onDelete ? (
            confirmDelete ? (
              <Button
                type="button"
                variant="destructive"
                onClick={() => void remove()}
                disabled={busy}
              >
                <Trans>Delete this view?</Trans>
              </Button>
            ) : (
              <Button
                type="button"
                variant="ghost"
                className="gap-1.5 text-destructive hover:text-destructive"
                onClick={() => setConfirmDelete(true)}
                disabled={busy}
              >
                <Trash2 className="h-4 w-4" />
                <Trans>Delete</Trans>
              </Button>
            )
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              <Trans>Cancel</Trans>
            </Button>
            <Button type="submit" disabled={!trimmed || busy}>
              <Trans>Save view</Trans>
            </Button>
          </div>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}
