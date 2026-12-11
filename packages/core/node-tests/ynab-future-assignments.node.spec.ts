import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  BudgetService,
  MonthlyBudgetService,
  NodeSqlJsAdapter,
  YNABImportService,
  configureBudgetSnapshot,
  type YNABApiPlanSnapshot,
} from '../src/index.js';

// Real YNAB captures of money assigned in later months (see
// test-data/ynab-future-assignments.md and the audit
// ynab-rta-future-fix-2026-12-08.md). Every expected value comes from YNAB:
// `to_be_budgeted` from the plan export (before money assigned later is taken
// out) and `shown_to_be_budgeted` from the months endpoint (what YNAB shows).
type Plan = YNABApiPlanSnapshot['plan'];
type FixtureMonth = Omit<Plan['months'][number], 'categories'> & {
  shown_to_be_budgeted: number;
  categories: Pick<Plan['categories'][number], 'id' | 'budgeted' | 'activity' | 'balance'>[];
};
type Fixture = Pick<
  Plan,
  'currency_format' | 'category_groups' | 'categories' | 'accounts' | 'payees'
> & {
  cases: {
    name: string;
    description: string;
    account_balances: Record<string, number>;
    transactions: Plan['transactions'];
    months: FixtureMonth[];
  }[];
};

const fixture = JSON.parse(
  readFileSync(new URL('./test-data/ynab-future-assignments.json', import.meta.url), 'utf8')
) as Fixture;

function snapshotFor(c: Fixture['cases'][number]): YNABApiPlanSnapshot {
  const category = (id: string) => fixture.categories.find((entry) => entry.id === id)!;
  const months = c.months.map(({ shown_to_be_budgeted: _shown, ...month }) => ({
    ...month,
    categories: month.categories.map((row) => ({ ...category(row.id), ...row })),
  }));
  return {
    serverKnowledge: 0,
    plan: {
      id: 'future-assignments',
      name: c.name,
      last_modified_on: '2026-12-08T00:00:00Z',
      first_month: months[0].month,
      last_month: months[months.length - 1].month,
      currency_format: fixture.currency_format,
      accounts: fixture.accounts.map((account) => ({
        ...account,
        balance: c.account_balances[account.id] ?? 0,
      })),
      category_groups: fixture.category_groups,
      categories: months[months.length - 1].categories,
      payees: fixture.payees,
      transactions: c.transactions,
      subtransactions: [],
      months,
    },
    monthSummaries: c.months.map((month) => ({
      month: month.month,
      deleted: false,
      to_be_budgeted: month.shown_to_be_budgeted,
    })),
  };
}

for (const verify of [false, true]) {
  describe(`YNAB future assignments (real captures${verify ? ', snapshot verify' : ''})`, () => {
    beforeAll(() => configureBudgetSnapshot({ verify }));
    afterAll(() => configureBudgetSnapshot({ verify: undefined }));

    for (const c of fixture.cases) {
      it(`${c.name}: ${c.description}`, async () => {
        const adapter = await NodeSqlJsAdapter.create();
        try {
          const result = await new YNABImportService(adapter).importYNABFromApiSnapshotWithSummary(
            snapshotFor(c),
            {
              spaceId: 'future-assignments',
              budgetName: c.name,
              currency: 'RSD',
              numberFormat: fixture.currency_format.example_format,
              badgeIcon: 'HelpCircle',
            }
          );
          expect(new BudgetService(adapter).getRtaMode(result.budgetId)).toBe('monthly');
          const verification = result.verification!;
          expect(verification.readyToAssign.mismatches).toEqual([]);
          expect(verification.categories.mismatches).toEqual([]);
          expect(verification.status).toBe('passed');
          expect(verification.readyToAssign.checked).toBe(c.months.length);

          const monthly = new MonthlyBudgetService(adapter);
          for (const month of c.months) {
            const key = month.month.slice(0, 7);
            const breakdown = monthly.getReadyToAssignBreakdown(result.budgetId, key);
            expect
              .soft(breakdown.readyToAssign, `${key} Ready to Assign`)
              .toBe(month.shown_to_be_budgeted);
            // YNAB's "Assigned in Future" line: export value minus shown value.
            expect
              .soft(breakdown.futureAssignments, `${key} assigned in future`)
              .toBe(month.to_be_budgeted - month.shown_to_be_budgeted);
          }
        } finally {
          adapter.close();
        }
      });
    }
  });
}
