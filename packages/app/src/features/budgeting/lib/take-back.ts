import type { GetMonthlyBudgetRow } from '@budgero/core/browser';

/** Milliunits to take from each category, by category ID. */
export type TakenByCategory = Readonly<Record<number, number>>;

/**
 * Categories money can be taken back from: those holding some. Card payment
 * categories are left out: their money already pays for spending on the card.
 */
export function takeBackCandidates(rows: readonly GetMonthlyBudgetRow[]): GetMonthlyBudgetRow[] {
  return rows.filter((row) => row.Available > 0 && row.fundingBreakdown === undefined);
}

export function totalTaken(taken: TakenByCategory): number {
  return Object.values(taken).reduce((sum, amount) => sum + amount, 0);
}

/** What one click takes from a category: all that is still missing, or all it has. */
export function fillAmount(available: number, readyToAssign: number, taken: TakenByCategory) {
  return Math.max(0, Math.min(available, -(readyToAssign + totalTaken(taken))));
}

/** The assignments that take the money back; a negative one is money from earlier months. */
export function takeBackAssignments(
  rows: readonly GetMonthlyBudgetRow[],
  taken: TakenByCategory,
  month: string,
  budgetId: number
) {
  return rows
    .filter((row) => (taken[row.CategoryID] ?? 0) > 0)
    .map((row) => ({
      categoryId: row.CategoryID,
      amount: row.Assigned - taken[row.CategoryID],
      month,
      budgetId,
    }));
}
