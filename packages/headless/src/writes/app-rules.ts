// The web app's input rules the op registry and core do not enforce themselves: what a user cannot enter in the
// app is refused here (422 with a message), so a REST client can neither save fractions of a cent nor park money
// where the app shows nothing. Runs on validated, ownership-checked args with the live DB.
import { getCurrencyInfo, type Services } from '@budgero/core/browser';
import { SchemaError } from './schemas.js';

type Args = Record<string, unknown>;

// ---- amounts ---------------------------------------------------------------------------------------

/**
 * How many decimals the app lets a user type for `currency`, and the matching step in storage units.
 * Fiat is stored in milliunits and the app's amount cells commit 2 decimals (useCalculatorState commitPrecision
 * = 2), so a fiat amount has at most min(2, the currency's minor units): USD/EUR 2, JPY 0. Crypto is stored at
 * 1e8 per unit (currencies/index.ts) and the app commits 8 decimals: every integer fits.
 */
export function amountPrecision(currency: string | null | undefined): {
  code: string;
  decimals: number;
  step: number;
} {
  const info = getCurrencyInfo(currency || 'USD');
  if (info.kind === 'crypto') return { code: info.code, decimals: 8, step: 1 };
  const decimals = Math.min(info.displayDecimals, 2);
  return { code: info.code, decimals, step: 10 ** (3 - decimals) };
}

export function precisionMessage(code: string, decimals: number): string {
  return decimals === 0
    ? `${code} amounts are whole numbers (no decimals)`
    : `${code} amounts have at most ${decimals} decimal${decimals === 1 ? '' : 's'}`;
}

/** Refuses an amount (storage units) with more decimals than `currency` allows. */
export function assertPrecision(
  field: string,
  value: unknown,
  currency: string | null | undefined
) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) return; // shape errors are the schema's
  const { code, decimals, step } = amountPrecision(currency);
  if (Math.abs(value) % step !== 0) throw new SchemaError(field, precisionMessage(code, decimals));
}

const accountCurrency = (s: Services, id: unknown) =>
  typeof id === 'number' ? s.accounts.getAccount(id).Currency : undefined;
const budgetCurrency = (s: Services, budgetId: number) =>
  s.budgets.getBudget(budgetId).DisplayCurrency;
const AMOUNT_KEYS = ['inflow', 'outflow'] as const;

function linesPrecision(path: string, lines: unknown, currency: string | undefined, s: Services) {
  if (!Array.isArray(lines)) return;
  lines.forEach((l: Args, i) => {
    for (const k of AMOUNT_KEYS) assertPrecision(`${path}.${i}.${k}`, l?.[k], currency);
    const target = l?.transferAccountId ?? l?.transfer_account_id;
    if (l?.receivedAmount !== undefined)
      assertPrecision(`${path}.${i}.receivedAmount`, l.receivedAmount, accountCurrency(s, target));
  });
}

/** Every amount an op carries, in the currency it is stored in. */
function assertAmounts(op: string, args: Args, s: Services, budgetId: number, hint: RuleHint) {
  switch (op) {
    case 'transactions.add': {
      const cur = accountCurrency(s, args.accountId);
      for (const k of AMOUNT_KEYS) assertPrecision(k, args[k], cur);
      linesPrecision('splits', args.splits, cur, s);
      return;
    }
    case 'transactions.addTransfer':
      for (const side of ['source', 'destination'] as const) {
        const leg = args[side] as Args;
        for (const k of AMOUNT_KEYS)
          assertPrecision(`${side}.${k}`, leg?.[k], accountCurrency(s, leg?.accountId));
      }
      return;
    case 'transactions.updateColumn': {
      const col = String(args.columnName).toLowerCase();
      if (col === 'inflownative' || col === 'outflownative') {
        const accountId =
          hint.accountId ?? s.transactions.getTransactionByID(args.id as number).AccountID;
        assertPrecision('newValue', args.newValue, accountCurrency(s, accountId));
      } else if (col === 'inflowconverted' || col === 'outflowconverted')
        assertPrecision('newValue', args.newValue, budgetCurrency(s, budgetId));
      return;
    }
    case 'transactions.saveSplits': {
      const parent = s.transactions.getTransactionByID(args.transactionId as number);
      const cur = accountCurrency(s, parent.AccountID);
      const amount = args.amount as Args | undefined;
      if (amount)
        for (const k of AMOUNT_KEYS)
          assertPrecision(
            `amount.${k}`,
            amount[k],
            amount.currency === 'converted' ? budgetCurrency(s, budgetId) : cur
          );
      linesPrecision('splits', args.splits, cur, s);
      return;
    }
    case 'monthlyBudgets.upsertAssignment':
      assertPrecision('amount', args.amount, budgetCurrency(s, budgetId));
      return;
    case 'monthlyBudgets.batchUpsertAssignments':
      (args.assignments as Args[]).forEach((a, i) =>
        assertPrecision(`assignments.${i}.amount`, a.amount, budgetCurrency(s, budgetId))
      );
      return;
    case 'recurring.create': {
      const input = args.input as Args;
      const cur = accountCurrency(s, input.accountId);
      assertPrecision('input.amount', input.amount, cur);
      linesPrecision('input.splits', input.splits, cur, s);
      return;
    }
    case 'recurring.update': {
      const patch = args.patch as Args;
      const accountId =
        patch.accountId ??
        s.recurring.getRecurringTransaction(args.id as number, { includeInactive: true }).accountId;
      const cur = accountCurrency(s, accountId);
      assertPrecision('patch.amount', patch.amount, cur);
      linesPrecision('patch.splits', patch.splits, cur, s);
      return;
    }
    case 'accounts.create':
      assertPrecision('balance', args.balance, args.currency as string);
      return;
  }
}

// ---- categories ------------------------------------------------------------------------------------

/** The app's category picker hides "Transfers" except where a transfer may be spent (category-picker-options.ts). */
export const isTransfersCategory = (name: string | null | undefined) =>
  (name ?? '').trim().toLowerCase() === 'transfers';

const onBudget = (s: Services, accountId: number) =>
  Number(s.accounts.getAccount(accountId).OnBudget) !== 0;

function refuseTransfersCategory(field: string, s: Services, categoryId: unknown) {
  if (typeof categoryId !== 'number') return;
  if (isTransfersCategory(s.categories.getCategory(categoryId).Name))
    throw new SchemaError(
      field,
      'a transaction cannot be put in Transfers: that category is only for transfers between accounts, so make a transfer instead'
    );
}

/**
 * Split lines (SplitEditor.tsx categoryMode / split-transfer.ts splitLineCategoryMode): Transfers is offered only
 * on a line that transfers from an on-budget parent to an off-budget account. A line paying an on-budget loan takes
 * any: core replaces it with the loan's linked category.
 */
function splitLineCategories(
  path: string,
  lines: unknown,
  parentAccountId: number,
  keys: { category: string; transfer: string },
  s: Services
) {
  if (!Array.isArray(lines)) return;
  lines.forEach((l: Args, i) => {
    const target = l?.[keys.transfer];
    const optional =
      typeof target === 'number' &&
      ((onBudget(s, parentAccountId) && !onBudget(s, target)) ||
        (Number(l.outflow) > 0 && s.splits.isLoanPayment(parentAccountId, target)));
    if (!optional) refuseTransfersCategory(`${path}.${i}.${keys.category}`, s, l?.[keys.category]);
  });
}

/**
 * A transfer's legs (add-transaction.utils.ts resolveTransferCategories): between two on-budget accounts both legs
 * are Transfers (core picks it); across the budget boundary only the on-budget leg may name a category.
 */
function transferLegCategories(args: Args, s: Services) {
  const src = args.source as Args;
  const dst = args.destination as Args;
  const srcOn = onBudget(s, src.accountId as number);
  const dstOn = onBudget(s, dst.accountId as number);
  for (const [side, leg, mayPick] of [
    ['source', src, srcOn && !dstOn],
    ['destination', dst, dstOn && !srcOn],
  ] as const) {
    const id = leg.categoryId;
    if (typeof id !== 'number' || mayPick) continue;
    if (isTransfersCategory(s.categories.getCategory(id).Name)) continue; // what core sets anyway
    throw new SchemaError(
      `${side}.categoryId`,
      srcOn && dstOn
        ? 'a transfer between two budget accounts has no category (only a transfer to or from an off-budget account can be spent from a category)'
        : 'only the leg in the on-budget account can have a category'
    );
  }
}

/** A transfer leg's category change (TransactionRow.tsx: read-only between on-budget accounts). */
function transferLegRecategorize(row: { ID: number; TransferID?: string | null }, s: Services) {
  if (!row.TransferID) return false;
  const legs = s.transactions.getTransactionsByTransferID(row.TransferID);
  if (legs.every((l) => onBudget(s, l.AccountID)))
    throw new SchemaError(
      'categoryId',
      `transaction ${row.ID} is one side of a transfer between two budget accounts: such transfers have no category. To count it as spending, delete the transfer and add a regular transaction in each account instead`
    );
  return true; // an off-budget transfer leg may pick any category, Transfers included
}

/** Rows of the planning view (BudgetingPage → getMonthlyBudget): the categories money can be assigned to. */
export function assignableRow(s: Services, budgetId: number, month: string, categoryId: number) {
  return s.monthlyBudgets
    .getMonthlyBudget(month, budgetId)
    .find((r) => r.CategoryID === categoryId);
}

export function notAssignableMessage(s: Services, categoryId: number, cleanup: boolean): string {
  const name = s.categories.getCategory(categoryId).Name;
  const cleanupHint = cleanup ? '. Only setting its existing assignment back to 0 is allowed' : '';
  return `${name} is not a budget category (the planning view has no row for it), so money assigned there would leave Ready to Assign and show nowhere${cleanupHint}`;
}

/**
 * An assignment must target a planning-view row. The one exception: an amount already assigned to a
 * non-row category (before this check existed) can be set back to 0, which returns it to Ready to Assign.
 */
export function assertAssignable(
  s: Services,
  budgetId: number,
  args: { categoryId: number; month: string; amount: number },
  field: string
) {
  if (assignableRow(s, budgetId, args.month, args.categoryId)) return;
  const current = s.monthlyBudgets.getMonthlyAssignmentValue(args.categoryId, args.month, budgetId);
  if (args.amount === 0 && current !== 0) return;
  throw new SchemaError(field, notAssignableMessage(s, args.categoryId, current !== 0));
}

function assertCategories(op: string, args: Args, s: Services, budgetId: number) {
  switch (op) {
    case 'transactions.add':
      refuseTransfersCategory('categoryId', s, args.categoryId);
      splitLineCategories(
        'splits',
        args.splits,
        args.accountId as number,
        { category: 'categoryId', transfer: 'transferAccountId' },
        s
      );
      return;
    case 'transactions.addTransfer':
      transferLegCategories(args, s);
      return;
    case 'transactions.saveSplits':
      splitLineCategories(
        'splits',
        args.splits,
        s.transactions.getTransactionByID(args.transactionId as number).AccountID,
        { category: 'category_id', transfer: 'transfer_account_id' },
        s
      );
      return;
    case 'transactions.updateColumn': {
      if (String(args.columnName).toLowerCase() !== 'categoryid') return;
      const row = s.transactions.getTransactionByID(args.id as number);
      if (!transferLegRecategorize(row, s)) refuseTransfersCategory('newValue', s, args.newValue);
      return;
    }
    case 'transactions.batchEdit':
      (args.edits as Args[]).forEach((e, i) => {
        if (e.categoryId === undefined) return;
        const row = s.transactions.getTransactionByID(e.id as number);
        if (!transferLegRecategorize(row, s))
          refuseTransfersCategory(`edits.${i}.categoryId`, s, e.categoryId);
      });
      return;
    case 'transactions.reassign':
      refuseTransfersCategory('newCategoryId', s, args.newCategoryId);
      return;
    case 'monthlyBudgets.upsertAssignment':
      assertAssignable(s, budgetId, args as never, 'categoryId');
      return;
    case 'monthlyBudgets.batchUpsertAssignments':
      (args.assignments as Args[]).forEach((a, i) =>
        assertAssignable(s, budgetId, a as never, `assignments.${i}.categoryId`)
      );
      return;
    case 'recurring.create':
    case 'recurring.update': {
      const t = (args.input ?? args.patch) as Args;
      const path = args.input ? 'input' : 'patch';
      if (t.toAccountId == null) refuseTransfersCategory(`${path}.categoryId`, s, t.categoryId);
      const accountId =
        (t.accountId as number | undefined) ??
        s.recurring.getRecurringTransaction(args.id as number, { includeInactive: true }).accountId;
      splitLineCategories(
        `${path}.splits`,
        t.splits,
        accountId,
        { category: 'categoryId', transfer: 'transferAccountId' },
        s
      );
      return;
    }
  }
}

export interface RuleHint {
  /** PATCH: the account the row will be in when its amount is set (a move earlier in the same request). */
  accountId?: number;
}

/** The app's input rules for one op (see the file header). Throws SchemaError with a message. */
export function assertAppRules(
  op: string,
  args: Args,
  s: Services,
  budgetId: number,
  hint: RuleHint = {}
): void {
  assertAmounts(op, args, s, budgetId, hint);
  assertCategories(op, args, s, budgetId);
}
