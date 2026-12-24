import { Trans, useLingui } from '@lingui/react/macro';
import * as React from 'react';
import { Check, ChevronsUpDown } from 'lucide-react';

import { cn } from '@shared/lib/utils';
import { getErrorMessage } from '@shared/lib/errors';
import { Button } from '@shared/ui/button';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@shared/ui/command';
import { Popover, PopoverAnchor, PopoverTrigger, PopoverContent } from '@shared/ui/popover';
import {
  useCategories,
  useCategoryGroups,
  useAddCategory,
} from '@entities/category/api/useCategories';
import { useIsMobile } from '@shared/hooks/useIsMobile';
import { useComboboxKeyboardEntry } from '@shared/hooks/useComboboxKeyboardEntry';
import { useMonthlyBudget, useReadyToAssign } from '@entities/budget/api/useMonthlyBudget';
import { useUiStore } from '@shared/store/useUiStore';
import { getTodayISO } from '@shared/lib/date-utils';
import type { VirtualElement } from '@floating-ui/react';
import type { Category, CategoryGroup, GetMonthlyBudgetRow } from '@budgero/core/browser';
import { asMilli, formatMilli } from '@shared/lib/currency/milli';
import { CreateCategoryDialog } from '@features/category-management/ui/CreateCategoryDialog';
import { categorySearchScore, isCategoryVisibleInPicker } from './category-picker-options';

const EMPTY_MONTHLY_ROWS: GetMonthlyBudgetRow[] = [];

interface SearchableCategorySelectProps {
  budgetId: number;
  selectedCategoryId: number | null;
  onCategorySelect: (categoryId: number) => void;
  placeholder?: string;
  triggerClassName?: string;
  popoverContentClassName?: string;
  includeReadyToAssign?: boolean; // Inject special RTA option at top
  readyToAssignLabel?: string; // Custom label for RTA
  excludeCategoryId?: number; // Optionally filter a category (e.g., source)
  showAvailableForMonth?: boolean; // Show "Available" next to each category (defaults to true)
  month?: string; // Override month (defaults to today's calendar month)
  onlyPositiveAvailable?: boolean; // Only list categories with available > 0 (e.g., cover sources)
  categories?: Category[];
  categoryGroups?: CategoryGroup[];
  monthlyRows?: GetMonthlyBudgetRow[];
  readyToAssignAmount?: number;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** System-only by default; enable only for transfers with an off-budget leg. */
  includeTransfers?: boolean;
  /** Type to open, Enter/Tab picks and moves on (see useComboboxKeyboardEntry). */
  keyboardEntry?: boolean;
}

export function SearchableCategorySelect({
  budgetId,
  selectedCategoryId,
  onCategorySelect,
  placeholder = 'Select a category',
  triggerClassName,
  popoverContentClassName,
  includeReadyToAssign = false,
  readyToAssignLabel = 'Ready To Assign',
  excludeCategoryId,
  showAvailableForMonth = true,
  month,
  onlyPositiveAvailable = false,
  categories: providedCategories,
  categoryGroups: providedCategoryGroups,
  monthlyRows: providedMonthlyRows,
  readyToAssignAmount: providedReadyToAssignAmount,
  defaultOpen = false,
  onOpenChange,
  includeTransfers = false,
  keyboardEntry = false,
}: SearchableCategorySelectProps) {
  const { t } = useLingui();
  const [open, setOpen] = React.useState(defaultOpen);
  const [searchTerm, setSearchTerm] = React.useState('');
  const [createDialogOpen, setCreateDialogOpen] = React.useState(false);
  const [pendingCategoryName, setPendingCategoryName] = React.useState('');
  const [selectedGroupIdForCreate, setSelectedGroupIdForCreate] = React.useState<number | null>(
    null
  );
  const [createError, setCreateError] = React.useState<string | null>(null);

  const categoryGroupsQuery = useCategoryGroups(budgetId, providedCategoryGroups === undefined);
  const categoryGroupsData = providedCategoryGroups ?? categoryGroupsQuery.data;
  const isLoadingGroups = providedCategoryGroups === undefined && categoryGroupsQuery.isLoading;
  const errorGroups = providedCategoryGroups === undefined ? categoryGroupsQuery.error : null;

  const categoriesQuery = useCategories(budgetId, providedCategories === undefined);
  const categoriesData = providedCategories ?? categoriesQuery.data;
  const isLoadingCategories = providedCategories === undefined && categoriesQuery.isLoading;
  const errorCategories = providedCategories === undefined ? categoriesQuery.error : null;
  const addCategoryMutation = useAddCategory();

  const normalizedSearch = React.useMemo(() => searchTerm.trim().toLowerCase(), [searchTerm]);
  const noMatchesForSearch = React.useMemo(() => {
    if (!normalizedSearch) return false;
    const groupNames = new Map((categoryGroupsData ?? []).map((group) => [group.ID, group.Name]));
    return !(categoriesData ?? []).some(
      (cat) =>
        categorySearchScore(normalizedSearch, cat.Name, groupNames.get(cat.CategoryGroupID)) > 0
    );
  }, [categoriesData, categoryGroupsData, normalizedSearch]);

  const canOfferCreate = normalizedSearch.length > 0 && noMatchesForSearch;
  const isMobile = useIsMobile();
  const isCoarsePointer = useCoarsePointer();
  // Phones, and touch screens in the wide layout (unfolded foldables, tablets):
  // pin the list under the top of the screen. Anchored to the cell, the list
  // flips above it when the on-screen keyboard shrinks the page, and a cell in
  // the lower half ends up under the keyboard with the list.
  const pinToTop = isMobile || isCoarsePointer;
  const triggerRef = React.useRef<HTMLButtonElement | null>(null);
  const entry = useComboboxKeyboardEntry({
    enabled: keyboardEntry,
    triggerRef,
    openWithSearch: (typed) => {
      setSearchTerm(typed);
      setOpen(true);
    },
    close: () => setOpen(false),
  });
  const popoverContentRef = React.useRef<HTMLDivElement | null>(null);
  const headerAnchorRef = React.useRef<VirtualElement | null>(null);
  const [, forceVirtualAnchorUpdate] = React.useReducer((count: number) => count + 1, 0);

  const effectiveMonth = month || getTodayISO().slice(0, 7);
  const globalLocalizer = useUiStore((s) => s.globalLocalizer);
  // Available and Ready to Assign only show in the open list, so a closed
  // picker doesn't compute (or refetch) the month's budget.
  const monthlyBudgetQuery = useMonthlyBudget(
    effectiveMonth,
    budgetId,
    open && providedMonthlyRows === undefined
  );
  const monthlyRows = providedMonthlyRows ?? monthlyBudgetQuery.data ?? EMPTY_MONTHLY_ROWS;
  const availableByCategory = React.useMemo(() => {
    const map = new Map<number, number>();
    (monthlyRows || []).forEach((row) => {
      if (row.CategoryID > 0) map.set(row.CategoryID, row.Available || 0);
    });
    return map;
  }, [monthlyRows]);
  const readyToAssignQuery = useReadyToAssign(
    budgetId,
    undefined,
    open && providedReadyToAssignAmount === undefined
  );
  const readyToAssignAmount = providedReadyToAssignAmount ?? readyToAssignQuery.data ?? 0;

  React.useEffect(() => {
    onOpenChange?.(open);
  }, [onOpenChange, open]);

  const popoverSide = 'bottom';
  const popoverCollisionPadding = React.useMemo(() => {
    return pinToTop ? { top: 12, bottom: 12 } : 12;
  }, [pinToTop]);

  const updateMobileLayoutMetrics = React.useCallback(() => {
    if (typeof document === 'undefined') {
      headerAnchorRef.current = null;
      forceVirtualAnchorUpdate();
      return;
    }

    const mobileTopBar = document.querySelector<HTMLElement>('[data-mobile-top-bar]');
    if (!mobileTopBar || mobileTopBar.getClientRects().length === 0) {
      // Wide layout on a touch screen: no top bar, so anchor to the top edge
      // of the screen, centred.
      headerAnchorRef.current = {
        getBoundingClientRect: () => {
          const x = window.innerWidth / 2;
          return DOMRect.fromRect({ x, y: 0, width: 0, height: 0 });
        },
      };
      forceVirtualAnchorUpdate();
      return;
    }

    const virtualElement: VirtualElement = {
      getBoundingClientRect: () => mobileTopBar.getBoundingClientRect(),
      contextElement: mobileTopBar,
    };

    headerAnchorRef.current = virtualElement;
    forceVirtualAnchorUpdate();
  }, [forceVirtualAnchorUpdate]);

  React.useEffect(() => {
    if (!pinToTop) {
      headerAnchorRef.current = null;
      forceVirtualAnchorUpdate();
      return;
    }

    if (!open) {
      return;
    }

    updateMobileLayoutMetrics();

    if (typeof window === 'undefined') {
      return;
    }

    const handleResizeOrScroll = () => updateMobileLayoutMetrics();

    window.addEventListener('resize', handleResizeOrScroll);
    window.addEventListener('scroll', handleResizeOrScroll, true);

    return () => {
      window.removeEventListener('resize', handleResizeOrScroll);
      window.removeEventListener('scroll', handleResizeOrScroll, true);
    };
  }, [pinToTop, open, updateMobileLayoutMetrics]);

  React.useEffect(() => {
    if (!open) {
      return;
    }

    if (typeof document === 'undefined') {
      return;
    }

    const handlePointerDown = (event: PointerEvent) => {
      const triggerEl = triggerRef.current;
      const contentEl = popoverContentRef.current;
      const { target } = event;

      if (!(target instanceof Node)) {
        return;
      }

      if (triggerEl?.contains(target) || contentEl?.contains(target)) {
        return;
      }

      setOpen(false);
    };

    document.addEventListener('pointerdown', handlePointerDown);

    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
    };
  }, [open]);

  const openCreateDialog = React.useCallback(() => {
    if (!canOfferCreate) return;
    const trimmed = searchTerm.trim();
    if (!trimmed) return;
    setPendingCategoryName(trimmed);
    setCreateError(null);
    const firstGroupId = categoryGroupsData?.[0]?.ID ?? null;
    setSelectedGroupIdForCreate((prev) => prev ?? firstGroupId);
    setCreateDialogOpen(true);
    setOpen(false);
  }, [canOfferCreate, searchTerm, categoryGroupsData]);

  React.useEffect(() => {
    if (!createDialogOpen) return;
    if (!selectedGroupIdForCreate && categoryGroupsData?.length) {
      setSelectedGroupIdForCreate(categoryGroupsData[0].ID);
    }
  }, [createDialogOpen, selectedGroupIdForCreate, categoryGroupsData]);

  const handleConfirmCreate = React.useCallback(async () => {
    const name = pendingCategoryName.trim();
    if (!name || !selectedGroupIdForCreate) {
      return;
    }
    setCreateError(null);
    try {
      const newCategoryId = await addCategoryMutation.mutateAsync({
        name,
        groupId: selectedGroupIdForCreate,
        budgetId,
        note: '',
      });
      onCategorySelect(newCategoryId);
      setCreateDialogOpen(false);
      setOpen(false);
      setSearchTerm('');
    } catch (err) {
      const fallback = t`Failed to create category.`;
      // `|| fallback` also covers Error instances with an empty message.
      setCreateError(getErrorMessage(err, fallback) || fallback);
    }
  }, [
    t,
    addCategoryMutation,
    budgetId,
    onCategorySelect,
    pendingCategoryName,
    selectedGroupIdForCreate,
  ]);

  const handleCreateDialogOpenChange = React.useCallback((nextOpen: boolean) => {
    setCreateDialogOpen(nextOpen);
    if (!nextOpen) {
      setCreateError(null);
    }
  }, []);

  // Items carry [name, group name] as keywords; their value is only an ID, so
  // two categories with the same name in different groups stay separate.
  const commandFilter = React.useCallback(
    (value: string, search: string, keywords?: string[]) =>
      categorySearchScore(search, keywords?.[0] ?? value, keywords?.[1]),
    []
  );

  const { groupedCategories, currentSelectedCategoryName } = React.useMemo(() => {
    if (!categoriesData || !categoryGroupsData) {
      return { groupedCategories: [], currentSelectedCategoryName: '' };
    }

    const nameForSelectedId =
      selectedCategoryId === 0 && includeReadyToAssign
        ? readyToAssignLabel
        : categoriesData.find((c) => c.ID === selectedCategoryId)?.Name || '';

    const processedGroups = categoryGroupsData
      .map((group) => {
        const catsInGroup = categoriesData
          .filter((cat) => cat.CategoryGroupID === group.ID)
          .filter((cat) => isCategoryVisibleInPicker(cat.Name, includeTransfers))
          .filter((cat) => (excludeCategoryId ? cat.ID !== excludeCategoryId : true))
          .filter((cat) =>
            onlyPositiveAvailable ? (availableByCategory.get(cat.ID) ?? 0) > 0 : true
          )
          .sort((a, b) => a.Name.localeCompare(b.Name));

        return catsInGroup.length > 0
          ? {
              id: group.ID,
              name: group.Name,
              categories: catsInGroup,
            }
          : null;
      })
      .filter(
        (group): group is { id: number; name: string; categories: Category[] } => group !== null
      )
      .sort((a, b) => a.name.localeCompare(b.name));

    return {
      groupedCategories: processedGroups,
      currentSelectedCategoryName: nameForSelectedId,
    };
  }, [
    categoriesData,
    categoryGroupsData,
    includeTransfers,
    selectedCategoryId,
    excludeCategoryId,
    includeReadyToAssign,
    readyToAssignLabel,
    onlyPositiveAvailable,
    availableByCategory,
  ]);

  if (isLoadingGroups || isLoadingCategories) {
    return (
      <Button
        variant="outline"
        className={cn('w-[200px] justify-start text-muted-foreground', triggerClassName)}
        disabled
      >
        {placeholder}...
      </Button>
    );
  }

  if (errorGroups || errorCategories) {
    console.error('Error fetching categories/groups:', errorGroups || errorCategories);
    return (
      <Button
        variant="outline"
        className={cn('w-[200px] justify-start text-destructive', triggerClassName)}
        disabled
      >
        <Trans>Error loading data</Trans>
      </Button>
    );
  }

  if (!categoryGroupsData || !categoriesData) {
    return (
      <Button
        variant="outline"
        className={cn('w-[200px] justify-start text-muted-foreground', triggerClassName)}
        disabled
      >
        <Trans>No data available</Trans>
      </Button>
    );
  }

  return (
    <>
      <Popover open={open} onOpenChange={setOpen} modal>
        {pinToTop ? <PopoverAnchor virtualRef={headerAnchorRef} /> : null}
        <PopoverTrigger asChild>
          <Button
            ref={triggerRef}
            variant="outline"
            role="combobox"
            aria-expanded={open}
            onKeyDown={entry.onTriggerKeyDown}
            className={cn(
              'min-w-0 w-[200px] max-w-full justify-between overflow-hidden',
              !currentSelectedCategoryName && 'text-muted-foreground',
              triggerClassName
            )}
          >
            <span
              className="min-w-0 flex-1 truncate text-left"
              title={currentSelectedCategoryName || placeholder}
            >
              {currentSelectedCategoryName || placeholder}
            </span>
            <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          sheet="list"
          sheetTitle={t`Category`}
          ref={popoverContentRef}
          className={cn(
            'p-0 max-h-[50dvh] overflow-hidden',
            pinToTop
              ? 'w-full max-w-[22.5rem] rounded-xl border shadow-lg'
              : 'w-[--radix-popover-trigger-width]',
            popoverContentClassName
          )}
          align="center"
          side={pinToTop ? undefined : popoverSide}
          sideOffset={pinToTop ? 8 : 6}
          avoidCollisions={!pinToTop}
          collisionPadding={popoverCollisionPadding}
          onOpenAutoFocus={entry.onOpenAutoFocus}
          onCloseAutoFocus={entry.onCloseAutoFocus}
        >
          <Command className="h-full" filter={commandFilter}>
            <CommandInput
              placeholder={t`Search category...`}
              value={searchTerm}
              onValueChange={setSearchTerm}
              onKeyDown={(event) => {
                entry.onInputKeyDown(event);
                if (event.defaultPrevented) return;
                if (event.key === 'Enter' && canOfferCreate) {
                  event.preventDefault();
                  openCreateDialog();
                }
              }}
            />
            <CommandList
              className={cn(
                'category-selector-scrollbar overflow-y-auto overscroll-contain touch-pan-y',
                pinToTop ? 'max-h-[55dvh]' : 'max-h-[44dvh]'
              )}
            >
              <CommandEmpty>
                <div className="space-y-2">
                  <p>
                    <Trans>No category found.</Trans>
                  </p>
                  {canOfferCreate && (
                    <Button
                      size="sm"
                      className="w-full justify-center"
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={openCreateDialog}
                    >
                      <Trans>Create “{searchTerm.trim()}”</Trans>
                    </Button>
                  )}
                </div>
              </CommandEmpty>
              {includeReadyToAssign && (!onlyPositiveAvailable || readyToAssignAmount > 0) && (
                <CommandGroup heading={t`General`}>
                  <CommandItem
                    value={readyToAssignLabel.toLowerCase()}
                    onSelect={() => {
                      onCategorySelect(0);
                      entry.onPicked();
                      setOpen(false);
                      setSearchTerm('');
                    }}
                  >
                    <Check
                      className={cn(
                        'mr-2 h-4 w-4',
                        selectedCategoryId === 0 ? 'opacity-100' : 'opacity-0'
                      )}
                    />
                    <span className="flex-1">{readyToAssignLabel}</span>
                    {showAvailableForMonth && (
                      <span className="ml-2 text-xs text-muted-foreground tabular-nums">
                        {formatMilli(globalLocalizer, asMilli(readyToAssignAmount))}
                      </span>
                    )}
                  </CommandItem>
                </CommandGroup>
              )}
              {groupedCategories.map((group) => (
                <CommandGroup key={group.id} heading={group.name}>
                  {group.categories.map((category) => (
                    <CommandItem
                      key={category.ID}
                      value={`category-${category.ID}`}
                      keywords={[category.Name, group.name]}
                      onSelect={() => {
                        onCategorySelect(category.ID);
                        entry.onPicked();
                        setOpen(false);
                        setSearchTerm('');
                      }}
                    >
                      <Check
                        className={cn(
                          'mr-2 h-4 w-4',
                          selectedCategoryId === category.ID ? 'opacity-100' : 'opacity-0'
                        )}
                      />
                      <span className="flex-1">{category.Name}</span>
                      {showAvailableForMonth && (
                        <span
                          className={cn(
                            'ml-2 text-xs tabular-nums',
                            (availableByCategory.get(category.ID) ?? 0) < 0
                              ? 'text-red-600 dark:text-red-400'
                              : 'text-muted-foreground'
                          )}
                        >
                          {formatMilli(
                            globalLocalizer,
                            asMilli(availableByCategory.get(category.ID) ?? 0)
                          )}
                        </span>
                      )}
                    </CommandItem>
                  ))}
                </CommandGroup>
              ))}
              {groupedCategories.length === 0 && (
                <div className="p-4 text-center text-sm text-muted-foreground">
                  <Trans>No categories available to select.</Trans>
                </div>
              )}
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>

      <CreateCategoryDialog
        open={createDialogOpen}
        onOpenChange={handleCreateDialogOpenChange}
        categoryGroups={categoryGroupsData}
        pendingCategoryName={pendingCategoryName}
        onPendingCategoryNameChange={setPendingCategoryName}
        searchTerm={searchTerm}
        selectedGroupIdForCreate={selectedGroupIdForCreate}
        onSelectedGroupIdForCreateChange={setSelectedGroupIdForCreate}
        createError={createError}
        isPending={addCategoryMutation.isPending}
        onConfirm={handleConfirmCreate}
      />
    </>
  );
}

/** True on touch-first screens (no hover, coarse pointer), at any width. */
function coarsePointerQuery(): MediaQueryList | null {
  if (typeof window === 'undefined' || !window.matchMedia) return null;
  return window.matchMedia('(hover: none) and (pointer: coarse)');
}

function useCoarsePointer(): boolean {
  const [coarse, setCoarse] = React.useState(() => !!coarsePointerQuery()?.matches);
  React.useEffect(() => {
    const mql = coarsePointerQuery();
    if (!mql) return;
    const update = () => setCoarse(mql.matches);
    mql.addEventListener?.('change', update);
    return () => mql.removeEventListener?.('change', update);
  }, []);
  return coarse;
}
