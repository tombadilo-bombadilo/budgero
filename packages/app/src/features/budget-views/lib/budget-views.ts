/**
 * Budget views: which categories the budget table shows.
 *
 * A view is a condition on a category's month (money available, overspent,
 * ...) and, for views the user builds, a set of groups and categories. Built-in
 * views have only a condition. Saved views live in the budget's synced state
 * (every member of the budget sees them); which view is open is remembered per
 * user and budget.
 */

/** What a category's month must look like to show. */
export type BudgetViewCondition =
  'all' | 'available' | 'overspent' | 'activity' | 'assigned' | 'underfunded' | 'overfunded';

export const BUDGET_VIEW_CONDITIONS: readonly BudgetViewCondition[] = [
  'all',
  'available',
  'overspent',
  'activity',
  'assigned',
  'underfunded',
  'overfunded',
];

/** A view the user saved. Empty groupIds and categoryIds = every category. */
export interface SavedBudgetView {
  id: string;
  name: string;
  condition: BudgetViewCondition;
  /** Whole groups, by CategoryGroupID (categories added later show too). */
  groupIds: number[];
  /** Single categories, by CategoryID. */
  categoryIds: number[];
  /** Creation time (ms), for a stable order. */
  createdAt: number;
}

/** What the table filters by. */
export interface BudgetViewFilter {
  condition: BudgetViewCondition;
  groupIds: ReadonlySet<number>;
  categoryIds: ReadonlySet<number>;
}

/** `builtin:<condition>` or `saved:<id>`. */
export type BudgetViewKey = `builtin:${BudgetViewCondition}` | `saved:${string}`;

export const DEFAULT_BUDGET_VIEW_KEY: BudgetViewKey = 'builtin:all';

export const BUDGET_VIEW_NAME_MAX = 60;

export function isBudgetViewCondition(value: unknown): value is BudgetViewCondition {
  return typeof value === 'string' && (BUDGET_VIEW_CONDITIONS as readonly string[]).includes(value);
}

function idList(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((v): v is number => Number.isSafeInteger(v)))];
}

/** One stored view, or null when the entry is not a usable view. */
export function parseSavedBudgetView(id: string, value: unknown): SavedBudgetView | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (!name) return null;
  return {
    id,
    name: name.slice(0, BUDGET_VIEW_NAME_MAX),
    condition: isBudgetViewCondition(raw.condition) ? raw.condition : 'all',
    groupIds: idList(raw.groupIds),
    categoryIds: idList(raw.categoryIds),
    createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : 0,
  };
}

/** The stored map of views, oldest first. */
export function parseSavedBudgetViews(value: unknown): SavedBudgetView[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return [];
  return Object.entries(value as Record<string, unknown>)
    .map(([id, entry]) => parseSavedBudgetView(id, entry))
    .filter((view): view is SavedBudgetView => view !== null)
    .sort((a, b) => a.createdAt - b.createdAt || a.name.localeCompare(b.name));
}

/** The stored form of a view (its id is the map key). */
export function storedBudgetView(view: SavedBudgetView): Omit<SavedBudgetView, 'id'> {
  return {
    name: view.name.trim().slice(0, BUDGET_VIEW_NAME_MAX),
    condition: view.condition,
    groupIds: [...view.groupIds],
    categoryIds: [...view.categoryIds],
    createdAt: view.createdAt,
  };
}

export function parseBudgetViewKey(value: unknown): BudgetViewKey {
  if (typeof value !== 'string') return DEFAULT_BUDGET_VIEW_KEY;
  if (value.startsWith('builtin:')) {
    const condition = value.slice('builtin:'.length);
    return isBudgetViewCondition(condition) ? `builtin:${condition}` : DEFAULT_BUDGET_VIEW_KEY;
  }
  if (value.startsWith('saved:') && value.length > 'saved:'.length) {
    return value as BudgetViewKey;
  }
  return DEFAULT_BUDGET_VIEW_KEY;
}

/**
 * The filter for a view key. A saved view that is gone (deleted on another
 * device) falls back to every category.
 */
export function resolveBudgetView(
  key: BudgetViewKey,
  saved: readonly SavedBudgetView[]
): { key: BudgetViewKey; filter: BudgetViewFilter; view: SavedBudgetView | null } {
  if (key.startsWith('saved:')) {
    const view = saved.find((v) => `saved:${v.id}` === key);
    if (view) {
      return {
        key,
        view,
        filter: {
          condition: view.condition,
          groupIds: new Set(view.groupIds),
          categoryIds: new Set(view.categoryIds),
        },
      };
    }
    return resolveBudgetView(DEFAULT_BUDGET_VIEW_KEY, saved);
  }
  const condition = key.slice('builtin:'.length) as BudgetViewCondition;
  return { key, view: null, filter: builtinFilter(condition) };
}

export function builtinFilter(condition: BudgetViewCondition): BudgetViewFilter {
  return { condition, groupIds: new Set(), categoryIds: new Set() };
}

/** The view shows every category: no condition and no chosen groups. */
export function isEverythingView(filter: BudgetViewFilter): boolean {
  return filter.condition === 'all' && filter.groupIds.size === 0 && filter.categoryIds.size === 0;
}

/** The parts of a category row the filter reads. */
export interface BudgetViewRow {
  categoryId: number;
  categoryGroupId?: number;
  assigned: number;
  activity: number;
  available: number;
}

/** The category belongs to the view's groups or categories (or the view has none). */
export function inBudgetViewScope(filter: BudgetViewFilter, row: BudgetViewRow): boolean {
  if (filter.groupIds.size === 0 && filter.categoryIds.size === 0) return true;
  if (filter.categoryIds.has(row.categoryId)) return true;
  return row.categoryGroupId !== undefined && filter.groupIds.has(row.categoryGroupId);
}

/**
 * The category shows in the view. `goalMatches` answers the goal conditions
 * (it needs goal progress, which the table computes).
 */
export function matchesBudgetView(
  filter: BudgetViewFilter,
  row: BudgetViewRow,
  goalMatches: (kind: 'underfunded' | 'overfunded') => boolean
): boolean {
  if (!inBudgetViewScope(filter, row)) return false;
  switch (filter.condition) {
    case 'all':
      return true;
    case 'available':
      return row.available > 0;
    case 'overspent':
      return row.available < 0;
    case 'activity':
      return row.activity !== 0;
    case 'assigned':
      return row.assigned !== 0;
    case 'underfunded':
    case 'overfunded':
      return goalMatches(filter.condition);
  }
}

/** A new id for a saved view (unique enough across devices). */
export function newBudgetViewId(): string {
  const random =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 12)
      : Math.random().toString(36).slice(2, 14);
  return `v${Date.now().toString(36)}${random}`;
}
