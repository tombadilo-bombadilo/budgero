import { describe, expect, it } from 'vitest';
import type { GetTransactionsByAccountAndMonthRow } from '@budgero/core/browser';
import { asMilli } from '@shared/lib/currency/milli';
import {
  computeCoverageMonths,
  computeOnBudgetMonthlyFlow,
  getBiggestOnBudgetOutflows,
  selectGoalsForAtAGlance,
} from './at-a-glance.utils';

function transaction(
  id: number,
  outflow: number,
  accountOnBudget: boolean | undefined,
  options: { transferId?: string; category?: string; inflow?: number } = {}
): GetTransactionsByAccountAndMonthRow {
  return {
    ID: id,
    Date: '2026-09-01',
    Category: options.category ?? 'Test',
    Memo: '',
    Reconciled: false,
    InflowConverted: asMilli(options.inflow ?? 0),
    OutflowConverted: asMilli(outflow),
    AccountOnBudget: accountOnBudget,
    RunningBalanceConverted: asMilli(0),
    TransferID: options.transferId,
  };
}

describe('getBiggestOnBudgetOutflows', () => {
  it('excludes off-budget activity, transfers, and Transfers-category opening rows before ranking', () => {
    const result = getBiggestOnBudgetOutflows([
      transaction(1, 9_000_000, false),
      transaction(2, 3_000_000, true),
      transaction(3, 8_000_000, true, { transferId: 'transfer-1' }),
      transaction(4, 5_000_000, true),
      // Missing flags are legacy on-budget rows.
      transaction(5, 4_000_000, undefined),
      // Opening Initial Debt on an on-budget loan has category Transfers and empty TransferID.
      transaction(6, 1_426_032_000, true, { category: 'Transfers', transferId: '' }),
    ]);

    expect(result.map((item) => item.ID)).toEqual([4, 5, 2]);
  });
});

describe('computeOnBudgetMonthlyFlow', () => {
  it('sums only on-budget non-transfer inflows and outflows', () => {
    const flow = computeOnBudgetMonthlyFlow([
      transaction(1, 0, true, { inflow: 500_000, category: 'Income' }),
      transaction(2, 120_000, true, { category: 'Groceries' }),
      transaction(3, 999_000, false, { category: 'Investment' }),
      transaction(4, 1_426_032_000, true, { category: 'Transfers', transferId: '' }),
      transaction(5, 200_000, true, { transferId: 'xfer-1' }),
    ]);

    expect(flow).toEqual({ totalIncome: 500_000, totalOutflow: 120_000 });
  });
});

describe('computeCoverageMonths', () => {
  it('uses trailing average monthly spend when available and clamps negative balances to 0', () => {
    const covered = computeCoverageMonths({
      onBudgetBalance: 600_000,
      trailingMonthlyExpenses: [100_000, 200_000, 0],
      currentMonthOutflow: 50_000,
      daysElapsed: 10,
      daysInMonth: 30,
    });
    expect(covered).toEqual({ months: 4, usesTrailingAvg: true });

    const negative = computeCoverageMonths({
      onBudgetBalance: -50_000,
      trailingMonthlyExpenses: [100_000],
      currentMonthOutflow: 50_000,
      daysElapsed: 10,
      daysInMonth: 30,
    });
    expect(negative).toEqual({ months: 0, usesTrailingAvg: true });
  });

  it('falls back to projected MTD pace when trailing history is empty, or null with no spend', () => {
    const projected = computeCoverageMonths({
      onBudgetBalance: 300_000,
      trailingMonthlyExpenses: [],
      currentMonthOutflow: 50_000,
      daysElapsed: 10,
      daysInMonth: 30,
    });
    expect(projected).toEqual({ months: 2, usesTrailingAvg: false });

    const noSpend = computeCoverageMonths({
      onBudgetBalance: 300_000,
      trailingMonthlyExpenses: [],
      currentMonthOutflow: 0,
      daysElapsed: 10,
      daysInMonth: 30,
    });
    expect(noSpend).toEqual({ months: null, usesTrailingAvg: false });
  });
});

describe('selectGoalsForAtAGlance', () => {
  it('prioritizes underfunded goals before already-funded ones', () => {
    const goals = [
      {
        id: 1,
        name: 'Done A',
        categoryId: 1,
        percentage: 100,
        amountSaved: 100,
        monthlyTarget: 100,
      },
      { id: 2, name: 'Low', categoryId: 2, percentage: 25, amountSaved: 25, monthlyTarget: 100 },
      {
        id: 3,
        name: 'Done B',
        categoryId: 3,
        percentage: 100,
        amountSaved: 100,
        monthlyTarget: 100,
      },
      { id: 4, name: 'Mid', categoryId: 4, percentage: 60, amountSaved: 60, monthlyTarget: 100 },
      {
        id: 5,
        name: 'Done C',
        categoryId: 5,
        percentage: 100,
        amountSaved: 100,
        monthlyTarget: 100,
      },
    ];
    const result = selectGoalsForAtAGlance(goals, 4);
    expect(result.fundedCount).toBe(3);
    expect(result.totalCount).toBe(5);
    expect(result.items.map((g) => g.name)).toEqual(['Low', 'Mid', 'Done A', 'Done B']);
  });
});
