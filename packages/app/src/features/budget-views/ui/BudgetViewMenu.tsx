import { Trans, useLingui } from '@lingui/react/macro';
import { useState } from 'react';
import { Check, ChevronDown, Filter, Pencil, Plus } from 'lucide-react';
import { Button } from '@shared/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@shared/ui/dropdown-menu';
import { cn } from '@shared/lib/utils';
import {
  BUDGET_VIEW_CONDITIONS,
  DEFAULT_BUDGET_VIEW_KEY,
  type SavedBudgetView,
} from '@features/budget-views/lib/budget-views';
import type { BudgetViews } from '@features/budget-views/api/useBudgetViews';
import { useBudgetViewConditionLabels } from '@features/budget-views/ui/condition-labels';
import {
  BudgetViewDialog,
  type BudgetViewGroupOption,
} from '@features/budget-views/ui/BudgetViewDialog';

interface BudgetViewMenuProps {
  views: BudgetViews;
  /** Groups and categories to pick from when building a view. */
  groups: BudgetViewGroupOption[];
  className?: string;
}

/**
 * Picks what the budget table shows: a built-in view (money available,
 * overspent, ...) or one the user saved; also opens the view editor.
 */
export function BudgetViewMenu({ views, groups, className }: BudgetViewMenuProps) {
  const { t } = useLingui();
  const labels = useBudgetViewConditionLabels();
  const [editor, setEditor] = useState<{ open: boolean; view: SavedBudgetView | null }>({
    open: false,
    view: null,
  });

  const { activeKey, activeView, saved, select } = views;
  const filtered = activeKey !== DEFAULT_BUDGET_VIEW_KEY;
  const activeName = activeView ? activeView.name : labels[views.filter.condition].name;

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="outline"
            size="sm"
            className={cn(
              'h-8 w-full min-w-0 justify-between gap-1.5 rounded-lg border-border/70 bg-card/50 px-2.5 text-xs font-medium shadow-none hover:bg-muted/60',
              filtered &&
                'border-primary/50 bg-primary/10 text-primary hover:bg-primary/15 hover:text-primary',
              className
            )}
            aria-label={t`Budget view: ${activeName}`}
            data-testid="budget-view-trigger"
          >
            <span className="flex min-w-0 items-center gap-1.5">
              <Filter className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">{activeName}</span>
            </span>
            <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-60" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-64">
          <DropdownMenuLabel className="text-xs text-muted-foreground">
            <Trans>Show</Trans>
          </DropdownMenuLabel>
          {BUDGET_VIEW_CONDITIONS.map((condition) => {
            const key = `builtin:${condition}` as const;
            return (
              <DropdownMenuItem key={key} onSelect={() => select(key)} className="gap-2">
                <Check
                  className={cn('h-3.5 w-3.5', activeKey === key ? 'opacity-100' : 'opacity-0')}
                />
                <span className="flex min-w-0 flex-col">
                  <span>{labels[condition].name}</span>
                  {condition !== 'all' ? (
                    <span className="text-xs text-muted-foreground">{labels[condition].hint}</span>
                  ) : null}
                </span>
              </DropdownMenuItem>
            );
          })}
          <DropdownMenuSeparator />
          <DropdownMenuLabel className="text-xs text-muted-foreground">
            <Trans>My views</Trans>
          </DropdownMenuLabel>
          {saved.length === 0 ? (
            <p className="px-2 pb-1.5 text-xs text-muted-foreground">
              <Trans>Save the groups and categories you check often.</Trans>
            </p>
          ) : (
            saved.map((view) => {
              const key = `saved:${view.id}` as const;
              return (
                <DropdownMenuItem
                  key={key}
                  onSelect={() => select(key)}
                  className="group/view gap-2 pr-1"
                >
                  <Check
                    className={cn('h-3.5 w-3.5', activeKey === key ? 'opacity-100' : 'opacity-0')}
                  />
                  <span className="min-w-0 flex-1 truncate">{view.name}</span>
                  <button
                    type="button"
                    className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                    aria-label={t`Edit view ${view.name}`}
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setEditor({ open: true, view });
                    }}
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                </DropdownMenuItem>
              );
            })
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onSelect={() => setEditor({ open: true, view: null })}
            className="gap-2"
          >
            <Plus className="h-3.5 w-3.5" />
            <Trans>New view…</Trans>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <BudgetViewDialog
        open={editor.open}
        onOpenChange={(open) => setEditor((prev) => ({ ...prev, open }))}
        view={editor.view}
        initialCondition={activeView ? 'all' : views.filter.condition}
        groups={groups}
        onSave={async (view) => {
          await views.save(view);
          select(`saved:${view.id}`);
        }}
        onDelete={async (view) => {
          await views.remove(view.id);
        }}
      />
    </>
  );
}
