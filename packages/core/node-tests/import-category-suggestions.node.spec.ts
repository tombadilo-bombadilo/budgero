import { beforeEach, describe, expect, it } from 'vitest';
import {
  asMilli,
  categoryHistorySince,
  createCategorySuggester,
  NodeSqlJsAdapter,
  ServiceManager,
  type CategorySuggestionInput,
  type PayeeCategoryHistoryRow,
  type Services,
} from '../src';

const past = (over: Partial<PayeeCategoryHistoryRow>): PayeeCategoryHistoryRow => ({
  Payee: 'Corner Cafe',
  AccountID: 1,
  Currency: 'USD',
  CategoryID: 10,
  CategoryName: 'Coffee',
  CategoryGroupName: 'Everyday',
  Inflow: 0,
  Outflow: 5000,
  Count: 1,
  LastDate: '2026-06-01',
  ...over,
});
const groceries = { CategoryID: 20, CategoryName: 'Groceries' };
const row = (over: Partial<CategorySuggestionInput> = {}): CategorySuggestionInput => ({
  payee: 'Corner Cafe',
  accountId: 1,
  currency: 'USD',
  date: '2026-06-15',
  inflow: 0,
  outflow: 5000,
  ...over,
});
const suggest = (history: PayeeCategoryHistoryRow[], input = row()) =>
  createCategorySuggester(history)(input)?.categoryName ?? null;

describe('createCategorySuggester', () => {
  it('suggests what the payee was filed under, however the name is written', () => {
    expect(suggest([past({})])).toBe('Coffee');
    expect(suggest([past({})], row({ payee: '  CORNER-CAFE 00231' }))).toBe('Coffee');
    expect(suggest([past({ Payee: 'Corner Cafe #7' })])).toBe('Coffee');
    expect(suggest([past({})], row({ payee: 'Another Cafe' }))).toBeNull();
    expect(suggest([past({})], row({ payee: '' }))).toBeNull();
  });

  it('prefers the exact name over names that differ by a trailing id', () => {
    const history = [
      past({ Payee: 'Office 365' }),
      past({ Payee: 'Office', ...groceries, Count: 9 }),
    ];
    expect(suggest(history, row({ payee: 'office 365' }))).toBe('Coffee');
    expect(suggest(history, row({ payee: 'Office' }))).toBe('Groceries');
  });

  it('keeps money in and money out apart', () => {
    const history = [past({}), past({ ...groceries, Inflow: 9000, Outflow: 0 })];
    expect(suggest(history)).toBe('Coffee');
    expect(suggest(history, row({ inflow: 100, outflow: 0 }))).toBe('Groceries');
    expect(suggest([past({})], row({ inflow: 5000, outflow: 0 }))).toBeNull();
  });

  it("lets the row's account decide", () => {
    const history = [
      past({ ...groceries, AccountID: 1, Count: 30 }),
      past({ AccountID: 2, Count: 3 }),
    ];
    expect(suggest(history, row({ accountId: 1 }))).toBe('Groceries');
    expect(suggest(history, row({ accountId: 2 }))).toBe('Coffee');
    // An account without history (or a new one) uses the others.
    expect(suggest(history, row({ accountId: -1 }))).toBe('Groceries');
  });

  it('stays quiet when a single transaction in the account disagrees with the others', () => {
    const history = [
      past({ ...groceries, AccountID: 1, Count: 30 }),
      past({ AccountID: 2, Count: 1 }),
    ];
    expect(suggest(history, row({ accountId: 2 }))).toBeNull();
  });

  it('tells a small purchase from a big one at the same payee', () => {
    const history = [
      past({ Count: 4 }),
      past({ ...groceries, Outflow: 120_000, Count: 5 }),
      past({ ...groceries, Outflow: 110_000, Count: 5 }),
    ];
    expect(suggest(history)).toBe('Coffee');
    expect(suggest(history, row({ outflow: 5400 }))).toBe('Coffee');
    expect(suggest(history, row({ outflow: 118_000 }))).toBe('Groceries');
  });

  it('does not fall back to the big picture when similar amounts point elsewhere', () => {
    const snacks = { CategoryID: 30, CategoryName: 'Snacks' };
    const history = [
      past({ Count: 5 }),
      past({ ...snacks, Count: 5 }),
      past({ ...groceries, Outflow: 120_000, Count: 60 }),
    ];
    expect(suggest(history)).toBeNull();
  });

  it('compares amounts only within one currency', () => {
    const history = [
      past({ AccountID: 3, Currency: 'EUR', Count: 5 }),
      past({ ...groceries, AccountID: 1, Outflow: 90_000, Count: 1 }),
      past({ ...groceries, AccountID: 2, Outflow: 90_000, Count: 60 }),
    ];
    expect(suggest(history, row({ accountId: 9 }))).toBe('Groceries');
  });

  it('suggests nothing for mixed history, and follows a recent change of habit', () => {
    expect(suggest([past({ Count: 5 }), past({ ...groceries, Count: 5 })])).toBeNull();
    const changed = [
      past({ Count: 12, LastDate: '2024-06-01' }),
      past({ ...groceries, Count: 4, LastDate: '2026-05-20' }),
    ];
    expect(suggest(changed)).toBe('Groceries');
  });

  it('never suggests system or hidden categories, nor the Income fallback', () => {
    for (const system of [
      { CategoryName: 'Uncategorized', CategoryGroupName: 'Uncategorized' },
      { CategoryName: 'Transfers', CategoryGroupName: 'Transfers' },
      { CategoryName: 'Visa', CategoryGroupName: 'Credit Card Payments' },
      { CategoryName: 'Old hobby', CategoryGroupName: 'Hidden Categories' },
      { CategoryName: 'Income', CategoryGroupName: 'Income' },
    ]) {
      expect(suggest([past(system)])).toBeNull();
    }
    expect(
      suggest([
        past({ CategoryID: 1, CategoryName: 'Uncategorized', CategoryGroupName: 'x', Count: 9 }),
        past({}),
      ])
    ).toBe('Coffee');
  });

  it('reads the history nearest to the row, also when importing an old statement', () => {
    const history = Array.from({ length: 900 }, (_, i) => {
      const pad = (n: number) => String(n).padStart(2, '0');
      const month = Math.floor(i / 25);
      const date = `${2020 + Math.floor(month / 12)}-${pad((month % 12) + 1)}-${pad((i % 25) + 1)}`;
      return past({ LastDate: date, ...(i < 450 ? {} : groceries) });
    });
    expect(suggest(history, row({ date: '2020-02-01' }))).toBe('Coffee');
    expect(suggest(history, row({ date: '2026-06-01' }))).toBe('Groceries');
  });

  it('asks for history from three years before the first row', () => {
    expect(categoryHistorySince(['2026-05-02', '2025-01-31', ''])).toBe('2022-01-31');
    expect(categoryHistorySince([])).toBeUndefined();
  });

  it('gives the same answer whatever the row order', () => {
    const history = [
      past({ Count: 3 }),
      past({ ...groceries, Outflow: 7000, Count: 1 }),
      past({ AccountID: 2, LastDate: '2026-02-01' }),
    ];
    expect(suggest([...history].reverse())).toBe(suggest(history));
  });
});

describe('import suggestions from a real budget', () => {
  let services: Services;
  let budgetId: number;
  let checking: number;
  let savings: number;
  const category: Record<string, number> = {};

  beforeEach(async () => {
    const manager = new ServiceManager();
    await manager.initialize(await NodeSqlJsAdapter.create());
    services = manager.getServices();
    budgetId = await services.budgets.createBudget({
      name: 'Test',
      display_currency: 'USD',
      badge_icon: 'dollar',
      number_format: 'dollar',
      create_default_categories: true,
    });
    checking = (await services.accounts.createAccount('Checking', budgetId, 'checking', 'USD', 0))
      .ID;
    savings = (await services.accounts.createAccount('Savings', budgetId, 'savings', 'USD', 0)).ID;
    const group = services.categories.addCategoryGroup('Mine', budgetId);
    for (const name of ['Coffee', 'Food']) {
      category[name] = services.categories.addCategory(group, budgetId, name);
    }
  });

  const add = (payee: string, categoryId: number, outflow = 5000, transferId = '', on = checking) =>
    services.transactions.addTransaction(
      0,
      outflow,
      on,
      categoryId,
      budgetId,
      '2026-06-01',
      '',
      transferId,
      payee
    );
  const ask = (payee: string) =>
    createCategorySuggester(services.payees.getPayeeCategoryHistory(budgetId))(
      row({ payee, accountId: checking })
    )?.categoryName ?? null;

  it('counts equal rows together', async () => {
    await add('Corner Cafe', category.Coffee);
    await add('Corner Cafe', category.Coffee);
    const [history] = services.payees
      .getPayeeCategoryHistory(budgetId)
      .filter((r) => r.Payee === 'Corner Cafe');
    expect(history).toMatchObject({
      AccountID: checking,
      Currency: 'USD',
      CategoryName: 'Coffee',
      CategoryGroupName: 'Mine',
      Outflow: 5000,
      Count: 2,
      LastDate: '2026-06-01',
    });
    expect(ask('CORNER CAFE 991')).toBe('Coffee');
  });

  it('reads a split by its lines, which take over the payee when they have none', async () => {
    const id = await add('Corner Cafe', category.Food, 9000);
    const line = (categoryId: number, outflow: number, payee: string, order: number) => ({
      CategoryID: categoryId,
      Memo: '',
      Payee: payee,
      InflowConverted: asMilli(0),
      OutflowConverted: asMilli(outflow),
      InflowNative: asMilli(0),
      OutflowNative: asMilli(outflow),
      OrderIndex: order,
    });
    await services.splits.upsertSplits(id, [
      line(category.Coffee, 4000, '', 0),
      line(category.Food, 5000, 'Bakery', 1),
    ]);
    expect(ask('Corner Cafe')).toBe('Coffee');
    expect(ask('Bakery')).toBe('Food');
  });

  it('ignores transfers', async () => {
    await add('Move', category.Food, 5000, 'pair-1');
    await add('Move', category.Food, 5000, 'pair-1', savings);
    expect(ask('Move')).toBeNull();
  });

  it('knows what the continuous rules will do before the rows exist', () => {
    const rule = (name: string, contains: string, actions: unknown[], over = {}) =>
      services.rules.createRule({
        budgetId,
        name,
        conditions: [{ field: 'payee', operator: 'contains', value: contains }],
        actions,
        mode: 'continuous',
        enabled: true,
        ...over,
      } as Parameters<Services['rules']['createRule']>[0]);
    rule('Rename', 'card purchase', [{ type: 'payee.set', payload: { payee: 'Tesco' } }]);
    rule('File', 'tesco', [{ type: 'category.set', payload: { categoryId: category.Food } }]);
    rule('Off', 'cafe', [{ type: 'category.set', payload: { categoryId: category.Food } }], {
      enabled: false,
    });
    rule('Form only', 'cafe', [{ type: 'category.set', payload: { categoryId: category.Food } }], {
      mode: 'autofill',
    });
    const input = { memo: '', accountId: checking, amount: -5000 };
    expect(
      services.rules.previewContinuousRules(budgetId, [
        { ...input, payee: 'CARD PURCHASE 44' },
        { ...input, payee: 'Corner Cafe' },
      ])
    ).toEqual([
      { payee: 'Tesco', category: { categoryId: category.Food, ruleName: 'File' } },
      { payee: 'Corner Cafe' },
    ]);
  });
});
