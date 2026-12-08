import { describe, it, expect } from 'vitest';
import { NodeSqlJsAdapter, ServiceManager, DatabaseAdapter, asMilli } from '../src';

async function setup() {
  const adapter = await NodeSqlJsAdapter.create();
  const sm = new ServiceManager();
  await sm.initialize(adapter as DatabaseAdapter);
  const services = sm.getServices();
  const budgetId = await services.budgets.createBudget({
    name: 'RTA',
    display_currency: 'USD',
    badge_icon: 'dollar',
    number_format: '123,456.78',
    create_default_categories: true,
  });
  const incomeId = services.categories
    .getAllCategories(budgetId)
    .find((c: { Name: string }) => c.Name === 'Income')!.ID;
  const group = services.categories.addCategoryGroup('Spending', budgetId);
  const food = services.categories.addCategory(group, budgetId, 'Food');
  return { adapter, services, budgetId, incomeId, food };
}

// Available for a spending category in a given month.
function avail(services: any, month: string, budgetId: number, categoryId: number): number {
  return (
    services.monthlyBudgets
      .getMonthlyBudget(month, budgetId)
      .find((r: { CategoryID: number }) => r.CategoryID === categoryId)?.Available ?? 0
  );
}

// Available for the (single) CC Payment category in a given month.
function ccPayAvail(services: any, month: string, budgetId: number): number {
  return (
    services.monthlyBudgets
      .getMonthlyBudget(month, budgetId)
      .find((r: { CategoryGroup: string }) => r.CategoryGroup === 'Credit Card Payments')
      ?.Available ?? 0
  );
}

describe('Ready to Assign — monthly (YNAB-style) mode', () => {
  it('defaults to cumulative and is unaffected by the selected month', async () => {
    const { services, budgetId, incomeId, food } = await setup();
    const checking = await services.accounts.createAccount(
      'Checking',
      budgetId,
      'checking',
      'USD',
      asMilli(0)
    );
    await services.transactions.addTransaction(
      asMilli(1000),
      asMilli(0),
      checking.ID,
      incomeId,
      budgetId,
      '2024-01-05',
      'pay'
    );
    services.monthlyBudgets.upsertMonthlyAssignment(food, asMilli(300), '2024-01', budgetId);

    expect(services.budgets.getRtaMode(budgetId)).toBe('cumulative');
    // Cumulative is month-independent: 1000 income - 300 assigned = 700 everywhere.
    expect(services.monthlyBudgets.getReadyToAssign(budgetId, '2024-01')).toBe(asMilli(700));
    expect(services.monthlyBudgets.getReadyToAssign(budgetId, '2024-03')).toBe(asMilli(700));
  });

  it('counts an explicitly income-categorized transfer once', async () => {
    const { adapter, services, budgetId, incomeId } = await setup();
    services.budgets.updateRtaMode(budgetId, 'monthly');
    const checking = await services.accounts.createAccount(
      'Checking',
      budgetId,
      'checking',
      'USD',
      asMilli(0)
    );
    await services.transactions.addTransaction(
      asMilli(50000),
      asMilli(0),
      checking.ID,
      incomeId,
      budgetId,
      '2024-01-05',
      'Imported income transfer',
      'source-transfer'
    );
    // Imported ledgers can retain an explicit income category on a transfer.
    // The interactive transaction service defaults unmatched transfers to Transfers.
    adapter
      .prepare('UPDATE transactions SET CategoryID = ? WHERE BudgetID = ? AND TransferID = ?')
      .run(incomeId, budgetId, 'source-transfer');
    expect(services.monthlyBudgets.getReadyToAssign(budgetId, '2024-01')).toBe(50000);
  });

  it('counts income only through the selected month', async () => {
    const { services, budgetId, incomeId, food } = await setup();
    services.budgets.updateRtaMode(budgetId, 'monthly');
    const checking = await services.accounts.createAccount(
      'Checking',
      budgetId,
      'checking',
      'USD',
      asMilli(0)
    );
    // Income is dated in February.
    await services.transactions.addTransaction(
      asMilli(1000),
      asMilli(0),
      checking.ID,
      incomeId,
      budgetId,
      '2024-02-05',
      'pay'
    );
    services.monthlyBudgets.upsertMonthlyAssignment(food, asMilli(0), '2024-01', budgetId);

    // January can't see February's income yet.
    expect(services.monthlyBudgets.getReadyToAssign(budgetId, '2024-01')).toBe(asMilli(0));
    // February does.
    expect(services.monthlyBudgets.getReadyToAssign(budgetId, '2024-02')).toBe(asMilli(1000));
  });

  it('deducts later-month assignments, capped at what the month has left over (YNAB-style)', async () => {
    // Rule verified against YNAB's months endpoint and web app on 2026-12-08
    // (audits ynab-future-assignment-parity-2026-12-08.md and
    // ynab-rta-future-fix-2026-12-08.md; real captures in
    // ynab-future-assignments.node.spec.ts).
    const { services, budgetId, incomeId, food } = await setup();
    services.budgets.updateRtaMode(budgetId, 'monthly');
    const checking = await services.accounts.createAccount(
      'Checking',
      budgetId,
      'checking',
      'USD',
      asMilli(0)
    );
    await services.transactions.addTransaction(
      asMilli(1000),
      asMilli(0),
      checking.ID,
      incomeId,
      budgetId,
      '2024-01-05',
      'pay'
    );
    services.monthlyBudgets.upsertMonthlyAssignment(food, asMilli(100), '2024-01', budgetId);
    services.monthlyBudgets.upsertMonthlyAssignment(food, asMilli(200), '2024-02', budgetId);
    services.monthlyBudgets.upsertMonthlyAssignment(food, asMilli(300), '2024-04', budgetId);

    // January: 1000 income − 100 this month − 500 assigned in later months.
    const jan = services.monthlyBudgets.getReadyToAssignBreakdown(budgetId, '2024-01');
    expect(jan.assignments).toBe(asMilli(100));
    expect(jan.futureAssignments).toBe(asMilli(500));
    expect(jan.readyToAssign).toBe(asMilli(400));
    // March starts from February's leftover (700), not from February's 400.
    const mar = services.monthlyBudgets.getReadyToAssignBreakdown(budgetId, '2024-03');
    expect(mar.readyToAssign + mar.futureAssignments).toBe(asMilli(700));
    expect(mar.readyToAssign).toBe(asMilli(400));
    expect(
      services.monthlyBudgets.getReadyToAssignBreakdown(budgetId, '2024-04').futureAssignments
    ).toBe(asMilli(0));
    expect(services.monthlyBudgets.getReadyToAssign(budgetId, '2024-04')).toBe(asMilli(400));

    // Assign more ahead than January has left: earlier months bottom out at
    // zero and the excess shows up in the month it was assigned.
    services.monthlyBudgets.upsertMonthlyAssignment(food, asMilli(1000), '2024-04', budgetId);
    const janCapped = services.monthlyBudgets.getReadyToAssignBreakdown(budgetId, '2024-01');
    expect(janCapped.futureAssignments).toBe(asMilli(900));
    expect(janCapped.readyToAssign).toBe(asMilli(0));
    expect(services.monthlyBudgets.getReadyToAssign(budgetId, '2024-03')).toBe(asMilli(0));
    expect(services.monthlyBudgets.getReadyToAssign(budgetId, '2024-04')).toBe(asMilli(-300));

    // Taking money back in a later month counts against the net total, but a
    // net negative never raises a month above its leftover.
    services.monthlyBudgets.upsertMonthlyAssignment(food, asMilli(300), '2024-04', budgetId);
    services.monthlyBudgets.upsertMonthlyAssignment(food, asMilli(-50), '2024-05', budgetId);
    expect(
      services.monthlyBudgets.getReadyToAssignBreakdown(budgetId, '2024-01').futureAssignments
    ).toBe(asMilli(450));
    const apr = services.monthlyBudgets.getReadyToAssignBreakdown(budgetId, '2024-04');
    expect(apr.futureAssignments).toBe(asMilli(0));
    expect(apr.readyToAssign).toBe(asMilli(400));
    expect(services.monthlyBudgets.getReadyToAssign(budgetId, '2024-05')).toBe(asMilli(450));

    // Cumulative mode never reports future assignments separately.
    services.budgets.updateRtaMode(budgetId, 'cumulative');
    expect(
      services.monthlyBudgets.getReadyToAssignBreakdown(budgetId, '2024-01').futureAssignments
    ).toBe(asMilli(0));
  });

  it('matches YNAB: future income funds future assignments without going negative earlier', async () => {
    // Mirrors a real YNAB plan: Jul income 1150, Aug income 1000, Jul cash
    // overspend 150, assigned Jul 100 / Aug 1380 / Sep 20 / Oct 500 → YNAB
    // shows Ready to Assign 0 in every month. Its plan export reports the
    // amounts before later assignments are taken out (Jul 1050, Aug 520,
    // Sep 500), which is readyToAssign + futureAssignments here.
    const { services, budgetId, incomeId, food } = await setup();
    services.budgets.updateRtaMode(budgetId, 'monthly');
    const checking = await services.accounts.createAccount(
      'Checking',
      budgetId,
      'checking',
      'USD',
      asMilli(0)
    );
    await services.transactions.addTransaction(
      asMilli(1150),
      asMilli(0),
      checking.ID,
      incomeId,
      budgetId,
      '2026-07-01',
      'pay'
    );
    await services.transactions.addTransaction(
      asMilli(0),
      asMilli(250),
      checking.ID,
      food,
      budgetId,
      '2026-07-15',
      'groceries'
    );
    await services.transactions.addTransaction(
      asMilli(1000),
      asMilli(0),
      checking.ID,
      incomeId,
      budgetId,
      '2026-08-19',
      'pay'
    );
    services.monthlyBudgets.upsertMonthlyAssignment(food, asMilli(100), '2026-07', budgetId);
    services.monthlyBudgets.upsertMonthlyAssignment(food, asMilli(1380), '2026-08', budgetId);
    services.monthlyBudgets.upsertMonthlyAssignment(food, asMilli(20), '2026-09', budgetId);
    services.monthlyBudgets.upsertMonthlyAssignment(food, asMilli(500), '2026-10', budgetId);

    const jul = services.monthlyBudgets.getReadyToAssignBreakdown(budgetId, '2026-07');
    expect(jul.futureAssignments).toBe(asMilli(1050));
    expect(jul.readyToAssign).toBe(asMilli(0));
    const aug = services.monthlyBudgets.getReadyToAssignBreakdown(budgetId, '2026-08');
    expect(aug.priorCashOverspend).toBe(asMilli(150));
    expect(aug.futureAssignments).toBe(asMilli(520));
    expect(aug.readyToAssign).toBe(asMilli(0));
    const sep = services.monthlyBudgets.getReadyToAssignBreakdown(budgetId, '2026-09');
    expect(sep.readyToAssign + sep.futureAssignments).toBe(asMilli(500));
    expect(sep.readyToAssign).toBe(asMilli(0));
    expect(services.monthlyBudgets.getReadyToAssign(budgetId, '2026-10')).toBe(asMilli(0));
  });

  it('pulls prior-month cash overspending out of Ready to Assign and resets the category', async () => {
    const { services, budgetId, incomeId, food } = await setup();
    services.budgets.updateRtaMode(budgetId, 'monthly');
    const checking = await services.accounts.createAccount(
      'Checking',
      budgetId,
      'checking',
      'USD',
      asMilli(0)
    );
    await services.transactions.addTransaction(
      asMilli(1000),
      asMilli(0),
      checking.ID,
      incomeId,
      budgetId,
      '2024-01-01',
      'pay'
    );
    // Assign 150, spend 200 cash -> Food overspent by 50 in January.
    services.monthlyBudgets.upsertMonthlyAssignment(food, asMilli(150), '2024-01', budgetId);
    await services.transactions.addTransaction(
      asMilli(0),
      asMilli(200),
      checking.ID,
      food,
      budgetId,
      '2024-01-15',
      'groceries'
    );

    // January: overspend does NOT hit RTA yet; the category shows red.
    expect(services.monthlyBudgets.getReadyToAssign(budgetId, '2024-01')).toBe(asMilli(850));
    const janFood = services.monthlyBudgets
      .getMonthlyBudget('2024-01', budgetId)
      .find((r) => r.CategoryID === food)!;
    expect(janFood.Available).toBe(asMilli(-50));

    // February: the 50 overspend is pulled from RTA and Food resets to 0.
    expect(services.monthlyBudgets.getReadyToAssign(budgetId, '2024-02')).toBe(asMilli(800));
    const febFood = services.monthlyBudgets
      .getMonthlyBudget('2024-02', budgetId)
      .find((r) => r.CategoryID === food)!;
    expect(febFood.Available).toBe(asMilli(0));
  });

  it('does not pull credit-card overspending from Ready to Assign', async () => {
    const { services, budgetId, incomeId, food } = await setup();
    services.budgets.updateRtaMode(budgetId, 'monthly');
    const checking = await services.accounts.createAccount(
      'Checking',
      budgetId,
      'checking',
      'USD',
      asMilli(0)
    );
    const card = await services.accounts.createAccount(
      'Card',
      budgetId,
      'credit',
      'USD',
      asMilli(0)
    );
    await services.transactions.addTransaction(
      asMilli(1000),
      asMilli(0),
      checking.ID,
      incomeId,
      budgetId,
      '2024-01-01',
      'pay'
    );
    // Assign 100, spend 150 on the CREDIT card -> 50 over, but on credit.
    services.monthlyBudgets.upsertMonthlyAssignment(food, asMilli(100), '2024-01', budgetId);
    await services.transactions.addTransaction(
      asMilli(0),
      asMilli(150),
      card.ID,
      food,
      budgetId,
      '2024-01-15',
      'groceries'
    );

    // The credit overspend is card debt, never a Ready-to-Assign deduction.
    expect(services.monthlyBudgets.getReadyToAssign(budgetId, '2024-01')).toBe(asMilli(900));
    expect(services.monthlyBudgets.getReadyToAssign(budgetId, '2024-02')).toBe(asMilli(900));
  });

  it('cumulative mode keeps carrying a negative category balance forward', async () => {
    const { services, budgetId, incomeId, food } = await setup();
    const checking = await services.accounts.createAccount(
      'Checking',
      budgetId,
      'checking',
      'USD',
      asMilli(0)
    );
    await services.transactions.addTransaction(
      asMilli(1000),
      asMilli(0),
      checking.ID,
      incomeId,
      budgetId,
      '2024-01-01',
      'pay'
    );
    services.monthlyBudgets.upsertMonthlyAssignment(food, asMilli(150), '2024-01', budgetId);
    await services.transactions.addTransaction(
      asMilli(0),
      asMilli(200),
      checking.ID,
      food,
      budgetId,
      '2024-01-15',
      'groceries'
    );

    // Default cumulative mode: the -50 carries into February inside the category.
    const febFood = services.monthlyBudgets
      .getMonthlyBudget('2024-02', budgetId)
      .find((r) => r.CategoryID === food)!;
    expect(febFood.Available).toBe(asMilli(-50));
  });
});

// These mirror the five scenarios verified live against YNAB, using the same
// numbers observed there.
describe('Ready to Assign — monthly mode, credit-card behaviour', () => {
  async function setupWithCard() {
    const base = await setup();
    const checking = await base.services.accounts.createAccount(
      'Checking',
      base.budgetId,
      'checking',
      'USD',
      asMilli(0)
    );
    const card = await base.services.accounts.createAccount(
      'Card',
      base.budgetId,
      'credit',
      'USD',
      asMilli(0)
    );
    base.services.budgets.updateRtaMode(base.budgetId, 'monthly');
    await base.services.transactions.addTransaction(
      asMilli(1000),
      asMilli(0),
      checking.ID,
      base.incomeId,
      base.budgetId,
      '2024-01-01',
      'pay'
    );
    return { ...base, checking, card };
  }

  it('moves covered credit spending into the CC Payment category (RTA untouched)', async () => {
    const { services, budgetId, food, card } = await setupWithCard();
    services.monthlyBudgets.upsertMonthlyAssignment(food, asMilli(100), '2024-01', budgetId);
    await services.transactions.addTransaction(
      asMilli(0),
      asMilli(60),
      card.ID,
      food,
      budgetId,
      '2024-01-10',
      'groceries'
    );

    expect(avail(services, '2024-01', budgetId, food)).toBe(asMilli(40));
    expect(ccPayAvail(services, '2024-01', budgetId)).toBe(asMilli(60));
    expect(services.monthlyBudgets.getReadyToAssign(budgetId, '2024-01')).toBe(asMilli(900));
  });

  it('caps CC Payment funding at the covered amount on credit overspend', async () => {
    const { services, budgetId, food, card } = await setupWithCard();
    services.monthlyBudgets.upsertMonthlyAssignment(food, asMilli(100), '2024-01', budgetId);
    await services.transactions.addTransaction(
      asMilli(0),
      asMilli(140),
      card.ID,
      food,
      budgetId,
      '2024-01-10',
      'groceries'
    );

    // Category is credit-overspent by 40; only the covered 100 funds the card.
    expect(avail(services, '2024-01', budgetId, food)).toBe(asMilli(-40));
    expect(ccPayAvail(services, '2024-01', budgetId)).toBe(asMilli(100));
    // Credit overspend does not touch RTA, in-month or next month.
    expect(services.monthlyBudgets.getReadyToAssign(budgetId, '2024-01')).toBe(asMilli(900));
    expect(services.monthlyBudgets.getReadyToAssign(budgetId, '2024-02')).toBe(asMilli(900));
  });

  it('resets the overspent category next month while the CC Payment balance carries', async () => {
    const { services, budgetId, food, card } = await setupWithCard();
    services.monthlyBudgets.upsertMonthlyAssignment(food, asMilli(100), '2024-01', budgetId);
    await services.transactions.addTransaction(
      asMilli(0),
      asMilli(140),
      card.ID,
      food,
      budgetId,
      '2024-01-10',
      'groceries'
    );

    // February: category reset to 0, payment set-aside carried forward to 100.
    expect(avail(services, '2024-02', budgetId, food)).toBe(asMilli(0));
    expect(ccPayAvail(services, '2024-02', budgetId)).toBe(asMilli(100));
    expect(services.monthlyBudgets.getReadyToAssign(budgetId, '2024-02')).toBe(asMilli(900));
  });

  it('does not carry cash that already funded credit spending into the next month', async () => {
    const { services, budgetId, food, card, checking } = await setupWithCard();
    services.monthlyBudgets.upsertMonthlyAssignment(food, asMilli(100), '2024-01', budgetId);
    await services.transactions.addTransaction(
      asMilli(0),
      asMilli(140),
      card.ID,
      food,
      budgetId,
      '2024-01-10',
      'credit groceries'
    );
    await services.transactions.addTransaction(
      asMilli(0),
      asMilli(50),
      checking.ID,
      food,
      budgetId,
      '2024-02-10',
      'cash groceries'
    );

    // January's full 100 assignment funded part of the card purchase, so none
    // of it can cover February's cash purchase. That cash overspend reduces
    // March RTA once.
    expect(services.monthlyBudgets.getReadyToAssign(budgetId, '2024-02')).toBe(asMilli(900));
    expect(services.monthlyBudgets.getReadyToAssign(budgetId, '2024-03')).toBe(asMilli(850));
  });

  it('applies a card refund to the overspend, leaving the CC Payment balance capped', async () => {
    const { services, budgetId, food, card } = await setupWithCard();
    services.monthlyBudgets.upsertMonthlyAssignment(food, asMilli(100), '2024-01', budgetId);
    await services.transactions.addTransaction(
      asMilli(0),
      asMilli(140),
      card.ID,
      food,
      budgetId,
      '2024-01-10',
      'groceries'
    );
    await services.transactions.addTransaction(
      asMilli(20),
      asMilli(0),
      card.ID,
      food,
      budgetId,
      '2024-01-20',
      'refund'
    );

    // Refund reduces the credit overspend (-40 -> -20); funding stays capped at 100.
    expect(avail(services, '2024-01', budgetId, food)).toBe(asMilli(-20));
    expect(ccPayAvail(services, '2024-01', budgetId)).toBe(asMilli(100));
    expect(services.monthlyBudgets.getReadyToAssign(budgetId, '2024-01')).toBe(asMilli(900));
  });

  it('does not let a later assignment retroactively fund an earlier credit overspend', async () => {
    const { services, budgetId, food, card } = await setupWithCard();
    // January: credit spend with nothing assigned -> pure credit overspend.
    await services.transactions.addTransaction(
      asMilli(0),
      asMilli(50),
      card.ID,
      food,
      budgetId,
      '2024-01-10',
      'groceries'
    );
    // February: assign 100 to the category (does NOT pay down January's debt).
    services.monthlyBudgets.upsertMonthlyAssignment(food, asMilli(100), '2024-02', budgetId);

    expect(avail(services, '2024-01', budgetId, food)).toBe(asMilli(-50));
    // February funding stays 0 — the assignment funds the category, not the card.
    expect(ccPayAvail(services, '2024-02', budgetId)).toBe(asMilli(0));
    expect(avail(services, '2024-02', budgetId, food)).toBe(asMilli(100));
    // Credit overspend never hit RTA, so all 1000 income minus 100 assigned = 900.
    expect(services.monthlyBudgets.getReadyToAssign(budgetId, '2024-02')).toBe(asMilli(900));
  });

  it('reduces the CC Payment balance when the card is paid', async () => {
    const { services, budgetId, food, card, checking } = await setupWithCard();
    const transfersId = services.categories
      .getAllCategories(budgetId)
      .find((c: { Name: string }) => c.Name === 'Transfers')!.ID;
    services.monthlyBudgets.upsertMonthlyAssignment(food, asMilli(100), '2024-01', budgetId);
    await services.transactions.addTransaction(
      asMilli(0),
      asMilli(60),
      card.ID,
      food,
      budgetId,
      '2024-01-10',
      'groceries'
    );
    // Pay the card $60: transfer checking -> card (two linked legs).
    await services.transactions.addTransaction(
      asMilli(0),
      asMilli(60),
      checking.ID,
      transfersId,
      budgetId,
      '2024-01-25',
      'payment',
      'transfer-pay-1'
    );
    await services.transactions.addTransaction(
      asMilli(60),
      asMilli(0),
      card.ID,
      transfersId,
      budgetId,
      '2024-01-25',
      'payment',
      'transfer-pay-1'
    );

    // Set-aside money leaves the payment category to pay the card: 60 - 60 = 0.
    expect(ccPayAvail(services, '2024-01', budgetId)).toBe(asMilli(0));
  });

  it('does not touch Ready to Assign for a card that starts with debt', async () => {
    const { services, budgetId } = await setupWithCard();
    // A second card carrying $200 of pre-existing debt.
    await services.accounts.createAccount('Debt Card', budgetId, 'credit', 'USD', asMilli(-200));

    // RTA is unaffected; the debt shows only as the payment category being underfunded.
    expect(services.monthlyBudgets.getReadyToAssign(budgetId, '2024-01')).toBe(asMilli(1000));
  });

  it('records the credit overspend as a debt-creation event on the card', async () => {
    const { services, budgetId, food, card } = await setupWithCard();
    services.monthlyBudgets.upsertMonthlyAssignment(food, asMilli(100), '2024-01', budgetId);
    await services.transactions.addTransaction(
      asMilli(0),
      asMilli(140),
      card.ID,
      food,
      budgetId,
      '2024-01-10',
      'groceries'
    );

    const ccRow = services.monthlyBudgets
      .getMonthlyBudget('2024-01', budgetId)
      .find((r) => r.CategoryGroup === 'Credit Card Payments')!;
    expect(ccRow.debtBreakdown).toEqual([
      { categoryId: food, categoryName: 'Food', month: '2024-01', amount: asMilli(40) },
    ]);
  });

  it('splits category activity into cash and credit', async () => {
    const { services, budgetId, food, card, checking } = await setupWithCard();
    await services.transactions.addTransaction(
      asMilli(0),
      asMilli(90),
      card.ID,
      food,
      budgetId,
      '2024-01-10',
      'credit buy'
    );
    await services.transactions.addTransaction(
      asMilli(0),
      asMilli(30),
      checking.ID,
      food,
      budgetId,
      '2024-01-12',
      'cash buy'
    );

    const foodRow = services.monthlyBudgets
      .getMonthlyBudget('2024-01', budgetId)
      .find((r) => r.CategoryID === food)!;
    expect(foodRow.CreditActivity).toBe(asMilli(-90));
    expect(foodRow.CashActivity).toBe(asMilli(-30));
  });

  it('credits off-budget → on-budget transfers to Ready to Assign (both modes)', async () => {
    const { services, budgetId, incomeId } = await setup();
    const checking = await services.accounts.createAccount(
      'Checking',
      budgetId,
      'checking',
      'USD',
      asMilli(0)
    );
    const tracking = await services.accounts.createAccount(
      'Tracking Savings',
      budgetId,
      'savings',
      'USD',
      asMilli(0),
      undefined,
      false // off budget
    );
    const transfersCat = services.categories.getCategoryByName('Transfers', budgetId)!.ID;

    await services.transactions.addTransaction(
      asMilli(1000),
      asMilli(0),
      checking.ID,
      incomeId,
      budgetId,
      '2024-01-05',
      'pay'
    );

    const before = services.monthlyBudgets.getReadyToAssign(budgetId, '2024-01');

    // Move 200 from the off-budget tracking account into on-budget checking.
    const tId = `xfer_in_${Date.now()}`;
    await services.transactions.addTransaction(
      asMilli(200),
      asMilli(0),
      checking.ID,
      transfersCat,
      budgetId,
      '2024-01-10',
      'from tracking',
      tId
    );
    await services.transactions.addTransaction(
      asMilli(0),
      asMilli(200),
      tracking.ID,
      transfersCat,
      budgetId,
      '2024-01-10',
      'to checking',
      tId
    );

    // Cumulative: the inbound transfer is fresh budgetable cash.
    expect(services.monthlyBudgets.getReadyToAssign(budgetId, '2024-01') - before).toBe(
      asMilli(200)
    );

    // Monthly (YNAB-style): same, counted in the month it lands.
    services.budgets.updateRtaMode(budgetId, 'monthly');
    expect(services.monthlyBudgets.getReadyToAssign(budgetId, '2024-01')).toBe(asMilli(1200));
  });

  it('batches monthly breakdowns across multiple months matching individual calculations', async () => {
    const { services, budgetId, incomeId, food } = await setup();
    services.budgets.updateRtaMode(budgetId, 'monthly');
    const checking = await services.accounts.createAccount(
      'Checking',
      budgetId,
      'checking',
      'USD',
      asMilli(0)
    );

    await services.transactions.addTransaction(
      asMilli(1000),
      asMilli(0),
      checking.ID,
      incomeId,
      budgetId,
      '2024-01-05',
      'pay'
    );
    await services.transactions.addTransaction(
      asMilli(500),
      asMilli(0),
      checking.ID,
      incomeId,
      budgetId,
      '2024-02-05',
      'pay'
    );

    // Overspend food in Jan
    await services.transactions.addTransaction(
      asMilli(0),
      asMilli(100),
      checking.ID,
      food,
      budgetId,
      '2024-01-15',
      'food'
    );

    const months = ['2024-03', '2023-12', '2024-01', '2024-02', '2024-03'];
    const batchMap = services.monthlyBudgets.getReadyToAssignBreakdownMap(budgetId, months);
    // Independent expectations catch regressions even if the single-month
    // entry point delegates to the same batch implementation.
    expect(batchMap.get('2023-12')?.readyToAssign).toBe(0);
    expect(batchMap.get('2024-01')?.readyToAssign).toBe(1000);
    expect(batchMap.get('2024-02')?.readyToAssign).toBe(1400);
    expect(batchMap.get('2024-03')?.readyToAssign).toBe(1400);
    expect(batchMap.get('2024-01')?.priorCashOverspendDetails).toEqual([]);
    expect(batchMap.get('2024-03')?.priorCashOverspendDetails).toEqual([
      expect.objectContaining({ categoryId: food, month: '2024-01', amount: 100 }),
    ]);
    expect(services.monthlyBudgets.getReadyToAssignBreakdownMap(budgetId, [])).toEqual(new Map());

    for (const m of months) {
      const single = services.monthlyBudgets.getReadyToAssignBreakdown(budgetId, m);
      const batch = batchMap.get(m);
      expect(batch).toEqual(single);
    }
  });
});
