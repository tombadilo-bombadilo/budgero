import { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { cn } from '@shared/lib/utils';
import { BudgetRow } from '@features/budget-planning/lib/budget-transforms';
import { useFormatMaskedMilli } from '@features/budget-planning/lib/useFormatMaskedMilli';
import { PlanningAnimatedNumber } from './PlanningNumberAnimation';
import { GroupNameEditPopover } from './GroupNameEditPopover';
import { AddCategoryButton } from './AddCategoryButton';
import { GroupShareBadge } from './GroupShareBadge';
import {
  MOBILE_TABLE_ALLOCATED_CELL,
  MOBILE_TABLE_AVAILABLE_CELL,
  MOBILE_TABLE_GRID,
} from './mobile-table-columns';

interface CategoryGroupRowProps {
  item: BudgetRow;
  isCollapsed: boolean;
  onToggle: () => void;
  onAddCategory: (groupId: number) => void;
  onUpdateGroup: (id: number, name: string) => Promise<void>;
  onDeleteGroup: (item: BudgetRow) => Promise<void>;
  globalLocalizer: Intl.NumberFormat;
  isUpdating?: boolean;
  isDeleting?: boolean;
  /** Show the group's share of the month's total assigned next to its allocated total. */
  showGroupPercent?: boolean;
}

export function CategoryGroupRow({
  item,
  isCollapsed,
  onToggle,
  onAddCategory,
  onUpdateGroup,
  onDeleteGroup,
  globalLocalizer,
  isUpdating = false,
  isDeleting = false,
  showGroupPercent = false,
}: CategoryGroupRowProps) {
  const [editingGroupId, setEditingGroupId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState('');
  const hasGroupId = item.categoryGroupId !== undefined && item.categoryGroupId !== null;
  const groupId = hasGroupId ? Number(item.categoryGroupId) : null;
  const formatAmount = useFormatMaskedMilli(globalLocalizer);
  const shareBadge = showGroupPercent ? <GroupShareBadge share={item.assignedShare} /> : null;

  const handleSave = async () => {
    if (groupId !== null) {
      await onUpdateGroup(groupId, editingName);
      setEditingGroupId(null);
    }
  };

  const handleEditOpenChange = (open: boolean) => {
    if (open) {
      setEditingGroupId(item.id);
      setEditingName(item.name);
    } else {
      setEditingGroupId(null);
    }
  };

  return (
    <div className="bg-primary/[0.055] border-b border-border/40 select-none">
      <div className={cn(MOBILE_TABLE_GRID, 'min-h-10 pl-1 pr-2')}>
        {/* Group name column */}
        <div className="flex items-center gap-0.5 min-w-0">
          <button
            onClick={onToggle}
            aria-expanded={!isCollapsed}
            aria-label={item.name}
            className="grid h-10 w-5 shrink-0 place-items-center text-muted-foreground"
          >
            <ChevronDown
              className={cn(
                'size-3.5 motion-safe:transition-transform',
                isCollapsed && '-rotate-90'
              )}
            />
          </button>

          <GroupNameEditPopover
            groupId={groupId}
            open={editingGroupId === item.id}
            onOpenChange={handleEditOpenChange}
            name={editingName}
            onNameChange={setEditingName}
            onSave={handleSave}
            onDelete={() => onDeleteGroup(item)}
            isUpdating={isUpdating}
            isDeleting={isDeleting}
          >
            <span className="flex cursor-pointer items-center gap-1 text-[0.6875rem] font-semibold uppercase tracking-wide text-muted-foreground truncate">
              <span className="truncate">{item.name}</span>
              {shareBadge}
            </span>
          </GroupNameEditPopover>

          {groupId !== null && (
            <AddCategoryButton
              groupId={groupId}
              onAddCategory={onAddCategory}
              unstyled
              className="ml-auto h-9 w-6 shrink-0 flex items-center justify-center text-muted-foreground hover:text-primary"
              highlightClassName="text-primary animate-pulse"
              iconClassName="size-3.5"
            />
          )}
        </div>

        {/* Allocated total column */}
        <div
          className={cn(
            'text-right text-xs font-semibold text-foreground whitespace-nowrap tabular-nums',
            MOBILE_TABLE_ALLOCATED_CELL
          )}
        >
          <PlanningAnimatedNumber value={item.assigned} formatter={formatAmount} />
        </div>

        {/* Available total column */}
        <div
          className={cn(
            'text-right text-xs font-semibold whitespace-nowrap tabular-nums',
            MOBILE_TABLE_AVAILABLE_CELL,
            item.available < 0 ? 'text-red-600 dark:text-red-400' : 'text-muted-foreground'
          )}
        >
          <PlanningAnimatedNumber
            className="pr-3.5"
            value={item.available}
            formatter={formatAmount}
          />
        </div>
      </div>
    </div>
  );
}
