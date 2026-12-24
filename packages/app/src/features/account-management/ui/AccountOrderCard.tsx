import { Trans, useLingui } from '@lingui/react/macro';
import React from 'react';
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { toast } from 'sonner';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@shared/ui/card';
import { Button } from '@shared/ui/button';
import { ArrowDownAZ, ArrowUpDown, ChevronUp, ChevronDown, GripVertical, Pin } from 'lucide-react';
import { restrictToVerticalAxis } from '@shared/lib/dnd-modifiers';
import { cn } from '@shared/lib/utils';
import type { Account } from '@budgero/core/browser';
import { useReorderAccounts } from '@entities/account/api/useAccounts';
import { useActiveAccounts } from '@entities/account/api/useActiveAccounts';
import { AccountGlyph } from '@entities/account/ui/AccountGlyph';
import { getAccountTypeDefinition } from '@entities/account/model/accountTypes';
import { useUiStore } from '@shared/store/useUiStore';
import { sortByName } from '@shared/lib/sort-by-name';
import { applyAccountOrder } from '../lib/account-order';
import { useAccountShortList } from '../model/useAccountShortList';

function isOnBudget(account: Account): boolean {
  if (typeof account.OnBudget === 'boolean') return account.OnBudget;
  const def = getAccountTypeDefinition(account.Type);
  return def?.budgetType !== 'always-off';
}

interface AccountRowProps {
  account: Account;
  index: number;
  count: number;
  onMove: (index: number, direction: -1 | 1) => void;
  pinned: boolean;
  onTogglePinned?: (accountId: number) => void;
}

function AccountRow({ account, index, count, onMove, pinned, onTogglePinned }: AccountRowProps) {
  const { t } = useLingui();
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: account.ID });

  return (
    <li
      ref={setNodeRef}
      style={{
        transform: transform ? `translate3d(0, ${transform.y}px, 0)` : undefined,
        transition,
      }}
      className={cn(
        'flex items-center gap-2 rounded-lg border border-border/70 bg-background py-2 pr-3 pl-1',
        isDragging && 'relative z-10 shadow-lg'
      )}
    >
      <button
        type="button"
        ref={setActivatorNodeRef}
        className={cn(
          // touch-none: a finger on the handle drags the row, not the page.
          'inline-flex h-7 w-7 shrink-0 touch-none items-center justify-center rounded-md text-muted-foreground',
          'cursor-grab focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing'
        )}
        {...attributes}
        {...listeners}
        aria-label={t`Drag ${account.Name} to reorder`}
      >
        <GripVertical className="h-4 w-4" />
      </button>
      <AccountGlyph
        type={account.Type}
        currency={account.Currency}
        variant="chip"
        className="h-5 w-5 shrink-0"
      />
      <span className="min-w-0 flex-1 truncate text-sm">{account.Name}</span>
      <div className="flex items-center gap-1">
        {onTogglePinned && (
          <Button
            variant="ghost"
            size="icon"
            className={cn('h-7 w-7', pinned ? 'text-foreground' : 'text-muted-foreground')}
            aria-label={
              pinned
                ? t`Remove ${account.Name} from the short list`
                : t`Keep ${account.Name} in the short list`
            }
            aria-pressed={pinned}
            onClick={() => onTogglePinned(account.ID)}
          >
            <Pin className={cn('h-4 w-4', pinned && 'fill-current')} />
          </Button>
        )}
        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7"
          aria-label={t`Move ${account.Name} up`}
          disabled={index === 0}
          onClick={() => onMove(index, -1)}
        >
          <ChevronUp className="h-4 w-4" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7"
          aria-label={t`Move ${account.Name} down`}
          disabled={index === count - 1}
          onClick={() => onMove(index, 1)}
        >
          <ChevronDown className="h-4 w-4" />
        </Button>
      </div>
    </li>
  );
}

interface ReorderListProps {
  title: string;
  accounts: Account[];
  /** Saves the new order; settles when it is stored. */
  onReorder: (orderedIds: number[]) => Promise<void>;
  pinnedIds: ReadonlySet<number>;
  onTogglePinned?: (accountId: number) => void;
}

function ReorderList({ title, accounts, onReorder, pinnedIds, onTogglePinned }: ReorderListProps) {
  const { t, i18n } = useLingui();
  // The order being saved: a dropped row stays where it was dropped.
  const [pendingIds, setPendingIds] = React.useState<number[] | null>(null);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );

  if (accounts.length === 0) return null;

  const shown = applyAccountOrder(accounts, pendingIds);
  const ids = shown.map((account) => account.ID);
  const byName = sortByName(shown, i18n.locale).map((account) => account.ID);
  const isSorted = byName.every((id, index) => id === ids[index]);

  const save = async (next: number[]) => {
    setPendingIds(next);
    try {
      await onReorder(next);
    } catch {
      toast.error(t`Could not save the account order`);
    } finally {
      // A newer change keeps its own order on screen.
      setPendingIds((current) => (current === next ? null : current));
    }
  };

  const handleDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    void save(arrayMove(ids, ids.indexOf(Number(active.id)), ids.indexOf(Number(over.id))));
  };

  return (
    <div className="space-y-2">
      <div className="flex min-h-7 items-center justify-between gap-2">
        <p className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
          {title}
        </p>
        {accounts.length > 1 && (
          <Button
            variant="ghost"
            size="sm"
            className="h-7 text-xs text-muted-foreground"
            disabled={isSorted}
            onClick={() => void save(byName)}
          >
            <ArrowDownAZ className="h-4 w-4" />
            <Trans>Sort by name</Trans>
          </Button>
        )}
      </div>
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        modifiers={[restrictToVerticalAxis]}
        onDragEnd={handleDragEnd}
      >
        <SortableContext items={ids} strategy={verticalListSortingStrategy}>
          <ul className="space-y-1.5">
            {shown.map((account, index) => (
              <AccountRow
                key={account.ID}
                account={account}
                index={index}
                count={shown.length}
                onMove={(from, direction) => void save(arrayMove(ids, from, from + direction))}
                pinned={pinnedIds.has(account.ID)}
                onTogglePinned={onTogglePinned}
              />
            ))}
          </ul>
        </SortableContext>
      </DndContext>
    </div>
  );
}

export function AccountOrderCard() {
  const { t } = useLingui();

  const budgetId = useUiStore((state) => state.selectedBudget?.ID || 0);
  const { data: accounts } = useActiveAccounts(budgetId);
  const reorder = useReorderAccounts();
  const shortList = useAccountShortList();
  const onTogglePinned = shortList.canEdit ? shortList.togglePinned : undefined;

  const { onBudget, offBudget } = React.useMemo(
    () => ({
      onBudget: accounts.filter(isOnBudget),
      offBudget: accounts.filter((a) => !isOnBudget(a)),
    }),
    [accounts]
  );

  const handleReorder = async (orderedIds: number[]) => {
    if (!budgetId) return;
    await reorder.mutateAsync({ budgetId, orderedAccountIds: orderedIds });
  };

  const hasAccounts = onBudget.length > 0 || offBudget.length > 0;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Trans>
            <ArrowUpDown className="h-5 w-5" />
            Account order
          </Trans>
        </CardTitle>
        <CardDescription>
          <Trans>
            Drag accounts to set their order in the sidebar and the mobile navigation, or sort them
            by name. On-budget and off-budget accounts are ordered separately.
          </Trans>{' '}
          <Trans>
            Pin accounts to choose which ones a collapsed list shows (Show Less); a list with no
            pinned accounts picks them automatically.
          </Trans>
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        {!hasAccounts ? (
          <p className="text-sm text-muted-foreground">
            <Trans>No accounts to reorder yet.</Trans>
          </p>
        ) : (
          <>
            <ReorderList
              title={t`On budget`}
              accounts={onBudget}
              onReorder={handleReorder}
              pinnedIds={shortList.pinnedIds}
              onTogglePinned={onTogglePinned}
            />
            <ReorderList
              title={t`Off budget`}
              accounts={offBudget}
              onReorder={handleReorder}
              pinnedIds={shortList.pinnedIds}
              onTogglePinned={onTogglePinned}
            />
          </>
        )}
      </CardContent>
    </Card>
  );
}
