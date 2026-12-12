import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { GripVertical } from 'lucide-react';
import { cn } from '@shared/lib/utils';
import { CategoryGroupRow } from '@features/budget-planning/ui/CategoryGroupRow';
import { BudgetRow } from '@features/budget-planning/lib/budget-transforms';

interface DraggableCategoryGroupRowProps {
  id: string;
  item: BudgetRow;
  isCollapsed: boolean;
  onToggle: () => void;
  onAddCategory: (groupId: number) => void;
  onUpdateGroup: (id: number, name: string) => Promise<void>;
  onDeleteGroup: (item: BudgetRow) => Promise<void>;
  globalLocalizer: Intl.NumberFormat;
  isUpdating?: boolean;
  isDeleting?: boolean;
  isDragging?: boolean;
  isOver?: boolean;
  showGroupPercent?: boolean;
}

export function DraggableCategoryGroupRow({
  id,
  item,
  isCollapsed,
  onToggle,
  onAddCategory,
  onUpdateGroup,
  onDeleteGroup,
  globalLocalizer,
  isUpdating = false,
  isDeleting = false,
  isDragging = false,
  isOver = false,
  showGroupPercent = false,
}: DraggableCategoryGroupRowProps) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging: isSortableDragging,
  } = useSortable({ id });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={cn(
        'flex items-stretch transition-all duration-200 group',
        isSortableDragging && 'z-50',
        isDragging && 'opacity-50',
        isOver && !isDragging && 'ring-2 ring-primary/50 bg-primary/5'
      )}
    >
      <div
        {...attributes}
        {...listeners}
        className="flex w-9 flex-none cursor-grab items-center justify-center self-stretch border-b border-r border-border/40 bg-primary/[0.08] text-muted-foreground transition-colors active:cursor-grabbing active:bg-primary/20 active:text-foreground touch-none select-none"
      >
        <GripVertical className="size-4" />
      </div>

      <div className="min-w-0 flex-1">
        <CategoryGroupRow
          item={item}
          isCollapsed={isCollapsed}
          onToggle={onToggle}
          onAddCategory={onAddCategory}
          onUpdateGroup={onUpdateGroup}
          onDeleteGroup={onDeleteGroup}
          globalLocalizer={globalLocalizer}
          isUpdating={isUpdating}
          isDeleting={isDeleting}
          showGroupPercent={showGroupPercent}
        />
      </div>
    </div>
  );
}
