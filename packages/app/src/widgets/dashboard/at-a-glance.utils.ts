import type { GetTransactionsByAccountAndMonthRow } from '@budgero/core/browser';

const MIN_SPEND_DENOMINATOR = 1000; // milliunits (1 currency unit)

/**
 * True when a transaction represents real on-budget cashflow rather than a
 * transfer, an off-budget entry, or a system opening row (e.g. Initial Debt,
 * which lives in the Transfers category with an empty TransferID).
 */
export function isOnBudgetSpendingRow(transaction: GetTransactionsByAccountAndMonthRow): boolean {
  if (transaction.AccountOnBudget === false || Number(transaction.AccountOnBudget) === 0) {
    return false;
  }
  if (transaction.TransferID) {
    return false;
  }
  if (transaction.Category?.trim().toLowerCase() === 'transfers') {
    return false;
  }
  return true;
}

export function getBiggestOnBudgetOutflows(
  transactions: GetTransactionsByAccountAndMonthRow[],
  limit = 5
): GetTransactionsByAccountAndMonthRow[] {
  return transactions
    .filter(
      (transaction) => isOnBudgetSpendingRow(transaction) && (transaction.OutflowConverted || 0) > 0
    )
    .sort((a, b) => (b.OutflowConverted || 0) - (a.OutflowConverted || 0))
    .slice(0, limit);
}

export function computeOnBudgetMonthlyFlow(transactions: GetTransactionsByAccountAndMonthRow[]): {
  totalIncome: number;
  totalOutflow: number;
} {
  let totalIncome = 0;
  let totalOutflow = 0;
  for (const transaction of transactions) {
    if (!isOnBudgetSpendingRow(transaction)) continue;
    totalIncome += transaction.InflowConverted || 0;
    totalOutflow += transaction.OutflowConverted || 0;
  }
  return { totalIncome, totalOutflow };
}

export interface CoverageInput {
  /** Active non-debt on-budget balance (milliunits). */
  onBudgetBalance: number;
  /** Completed trailing months' total expenses (milliunits). */
  trailingMonthlyExpenses: number[];
  /** Current month-to-date on-budget spending (milliunits). */
  currentMonthOutflow: number;
  daysElapsed: number;
  daysInMonth: number;
}

/**
 * Months of spending covered by current on-budget liquid funds.
 * Prefers the average of completed trailing months with spending so the first
 * days of a month or a single outlier bill don't distort coverage; falls back
 * to the current month's projected pace when there is no trailing history.
 */
export function computeCoverageMonths({
  onBudgetBalance,
  trailingMonthlyExpenses,
  currentMonthOutflow,
  daysElapsed,
  daysInMonth,
}: CoverageInput): { months: number | null; usesTrailingAvg: boolean } {
  const positiveTrailing = trailingMonthlyExpenses.filter(
    (expense) => expense >= MIN_SPEND_DENOMINATOR
  );
  const usesTrailingAvg = positiveTrailing.length > 0;
  const monthlySpend = usesTrailingAvg
    ? positiveTrailing.reduce((sum, expense) => sum + expense, 0) / positiveTrailing.length
    : daysElapsed > 0 && daysInMonth > 0
      ? (currentMonthOutflow / daysElapsed) * daysInMonth
      : currentMonthOutflow;

  if (monthlySpend < MIN_SPEND_DENOMINATOR) {
    return { months: null, usesTrailingAvg };
  }
  if (onBudgetBalance <= 0) {
    return { months: 0, usesTrailingAvg };
  }
  return { months: onBudgetBalance / monthlySpend, usesTrailingAvg };
}

export interface GoalProgressItem {
  id: number;
  name: string;
  categoryId: number;
  percentage: number;
  amountSaved: number;
  monthlyTarget: number;
}

/**
 * Prioritize underfunded / in-progress goals (< 100%) from lowest to highest
 * completion so the card highlights what still needs attention; backfill with
 * funded goals only when fewer than `limit` are still in progress.
 */
export function selectGoalsForAtAGlance<T extends GoalProgressItem>(
  goals: T[],
  limit = 4
): { items: T[]; fundedCount: number; totalCount: number } {
  const fundedCount = goals.filter((goal) => goal.percentage >= 100).length;
  const underfunded = goals
    .filter((goal) => goal.percentage < 100)
    .sort((a, b) => a.percentage - b.percentage);
  const funded = goals
    .filter((goal) => goal.percentage >= 100)
    .sort((a, b) => a.percentage - b.percentage);
  return {
    items: [...underfunded, ...funded].slice(0, limit),
    fundedCount,
    totalCount: goals.length,
  };
}
