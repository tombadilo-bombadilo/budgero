import type { DatabaseAdapter } from '../../database/interface.js';
import { getRow, run } from '../../database/sql.js';
import { NotFoundError } from '../../types';
import { CategoryService } from '../categories/index.js';
import { createLogger } from '../../logger.js';

const debugLog = createLogger('services:transactions');

/**
 * Ensures a category group exists for a budget, returning its ID.
 */
export function ensureCategoryGroup(
  categoryService: CategoryService,
  budgetId: number,
  groupName: string
): number {
  const group = categoryService.getCategoryGroupByName(groupName, budgetId);
  return group ? group.ID : categoryService.addCategoryGroup(groupName, budgetId);
}

/**
 * Ensures a category (and its group) exists for a budget, returning the
 * category ID. Checks the category by name first; only when it's missing is
 * the group ensured and the category created.
 */
export function ensureCategoryWithGroup(
  categoryService: CategoryService,
  budgetId: number,
  groupName: string,
  categoryName: string,
  note: string
): number {
  const existing = categoryService.getCategoryByName(categoryName, budgetId);
  if (existing) {
    return existing.ID;
  }

  return categoryService.addCategory(
    ensureCategoryGroup(categoryService, budgetId, groupName),
    budgetId,
    categoryName,
    note
  );
}

/**
 * Ensures the auto-generated "Transfers" category (and its group) exists for a budget,
 * returning its ID. Shared by transaction creation and split-transfer mirroring.
 */
export function ensureTransferCategory(categoryService: CategoryService, budgetId: number): number {
  return ensureCategoryWithGroup(
    categoryService,
    budgetId,
    'Transfers',
    'Transfers',
    'Auto-generated category for transfer transactions'
  );
}

/**
 * Ensures the "Uncategorized" category (and its group) exists for a budget, returning its ID.
 * Budgets created before 2025-08-20 don't have it (it was added to the defaults later, with no
 * backfill migration), so flows that rely on it — e.g. split parents — create it lazily here.
 */
export function ensureUncategorizedCategory(
  categoryService: CategoryService,
  budgetId: number
): number {
  return ensureCategoryWithGroup(
    categoryService,
    budgetId,
    'Uncategorized',
    'Uncategorized',
    'Auto-generated category for uncategorized transactions'
  );
}

/** The `linked_category_id` in a debt account's metadata (null when unset or unreadable). */
export function linkedCategoryOf(metadata: unknown): number | null {
  try {
    const parsed = (typeof metadata === 'string' ? JSON.parse(metadata || '{}') : metadata) as {
      linked_category_id?: unknown;
    } | null;
    return Number(parsed?.linked_category_id) || null;
  } catch {
    return null;
  }
}

/**
 * Ensures a loan or mortgage has its linked category ("Liabilities" group,
 * the account's name), returning its ID and storing the link in the account's
 * metadata when it creates one. With `verify`, a link to a category that no
 * longer exists counts as missing.
 */
export function ensureDebtAccountCategory(
  db: DatabaseAdapter,
  categoryService: CategoryService,
  debtAccountId: number,
  budgetId: number,
  { verify = false }: { verify?: boolean } = {}
): number {
  const account = getRow<{ ID: number; Name: string; Metadata: string }>(
    db,
    'SELECT ID, Name, Metadata FROM accounts WHERE ID = ?',
    debtAccountId
  );
  if (!account) throw new NotFoundError(`Debt account ${debtAccountId} not found`);

  const linked = linkedCategoryOf(account.Metadata);
  if (linked && (!verify || getRow(db, 'SELECT ID FROM categories WHERE ID = ?', linked))) {
    return linked;
  }

  let metadata: Record<string, unknown> = {};
  try {
    metadata = JSON.parse(account.Metadata || '{}');
  } catch {
    // Unreadable metadata: start over with the link alone.
  }
  const categoryId = categoryService.addCategory(
    ensureCategoryGroup(categoryService, budgetId, 'Liabilities'),
    budgetId,
    account.Name,
    `Linked category for ${account.Name} debt payments`
  );
  run(
    db,
    'UPDATE accounts SET Metadata = ? WHERE ID = ?',
    JSON.stringify({ ...metadata, linked_category_id: categoryId }),
    debtAccountId
  );
  debugLog(
    `Created linked category "${account.Name}" (ID: ${categoryId}) for debt account ${debtAccountId}`
  );
  return categoryId;
}
