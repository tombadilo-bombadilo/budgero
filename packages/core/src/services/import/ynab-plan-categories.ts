import type { YNABApiCategory, YNABApiPlan } from './types.js';

/**
 * Every category a YNAB plan knows about. YNAB's plan endpoint sometimes
 * returns an empty top-level `categories` list while each month still lists
 * its categories (seen on real plans in Dec 2026). Categories missing from the
 * top-level list are taken from the latest month that has them, so names,
 * groups and the internal flag stay available for history and assignments.
 */
export function ynabPlanCategories(
  plan: Pick<YNABApiPlan, 'categories' | 'months'>
): YNABApiCategory[] {
  const byId = new Map<string, YNABApiCategory>();
  for (const category of plan.categories) byId.set(category.id, category);
  const months = [...plan.months]
    .filter((month) => !month.deleted)
    .sort((a, b) => b.month.localeCompare(a.month));
  for (const month of months) {
    for (const category of month.categories || []) {
      if (!byId.has(category.id)) byId.set(category.id, category);
    }
  }
  return [...byId.values()];
}
