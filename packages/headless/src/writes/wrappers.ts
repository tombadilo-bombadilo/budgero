// REST wrappers: flat request fields → the ops they issue. Each op goes through validateArgs here;
// the route's shared pipeline then runs the ledger peek, ownership and `live` (the DB-reading checks).
import type { Services } from '@budgero/core/browser';
import { assertPrecision, notAssignableMessage, type RuleHint } from './app-rules.js';
import { SchemaError, validateArgs } from './schemas.js';

export interface OpCall {
  op: string;
  args: Record<string, unknown>;
  /** The request field an ownership failure on `newValue` is reported under (PATCH). */
  field?: string;
  /** What the app-rule checks need beyond the args (PATCH: the account an amount is set in). */
  hint?: RuleHint;
}
export interface Plan {
  /** Shape-validated ops; empty when they can only be built from the DB (`/move`). */
  ops: OpCall[];
  /** The final ops, from the live DB: runs after ownership, only when the request will execute. */
  live?: (s: Services) => OpCall[];
  /** DELETE: the rows the delete removes (core deletes a transfer's other leg and a split's mirrors too). */
  deletes?: (s: Services) => number[];
}
type Body = Record<string, unknown>;

const ID = /^[1-9]\d{0,15}$/;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const idParam = (v: string): unknown => (ID.test(v) ? Number(v) : v); // a non-numeric id fails the op schema
const call = (op: string, args: Body, budgetId: number): OpCall => ({
  op,
  args: validateArgs(op, args, { budgetId }),
});

function closed(body: Body, allowed: readonly string[]): void {
  for (const k of Object.keys(body)) if (!allowed.includes(k)) throw new SchemaError(k);
}
function flag(body: Body, k: string): boolean {
  if (body[k] === undefined) return false;
  if (typeof body[k] !== 'boolean') throw new SchemaError(k);
  return body[k] as boolean;
}
/** Reports an op-arg failure under the request field that produced it. */
function as<T>(field: string, fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof SchemaError && (e.field === 'newValue' || e.field === 'cleared'))
      throw new SchemaError(
        field,
        e.message === `invalid argument: ${e.field}` ? undefined : e.message
      );
    if (e instanceof SchemaError && e.field.startsWith('ids')) throw new SchemaError('id');
    throw e;
  }
}

export const addTransaction = (body: Body, b: number): Plan => ({
  ops: [call('transactions.add', body, b)],
});
export const addTransfer = (body: Body, b: number): Plan => ({
  ops: [call('transactions.addTransfer', body, b)],
});
export const deleteTransaction = (id: string, b: number): Plan => {
  const op = call('transactions.delete', { id: idParam(id) }, b);
  return {
    ops: [op],
    deletes: (s) =>
      s.transactions
        .getTransactionsForDelete([op.args.id as number])
        .map((t) => t.ID)
        .sort((x, y) => x - y),
  };
};

// fixed order, so a retry hashes and issues the same ops
const PATCH_COLUMNS = [
  // accountId before the amounts: they are then set in the destination account's currency, not re-converted.
  // Amounts are the account's own (native) amounts, as POST /v1/transactions takes them and as the app's register
  // edits them in its default account-currency display (useTransactionCellCommit.ts).
  ['memo', 'memo'],
  ['payee', 'payee'],
  ['date', 'date'],
  ['categoryId', 'categoryid'],
  ['accountId', 'accountid'],
  ['outflow', 'outflownative'],
  ['inflow', 'inflownative'],
] as const;

export function patchTransaction(id: string, body: Body, b: number): Plan {
  closed(body, [...PATCH_COLUMNS.map(([f]) => f), 'cleared']);
  const tx = idParam(id);
  const ops: OpCall[] = [];
  const movedTo = typeof body.accountId === 'number' ? { accountId: body.accountId } : {};
  for (const [field, columnName] of PATCH_COLUMNS) {
    if (Object.hasOwn(body, field))
      ops.push({
        ...as(field, () =>
          call('transactions.updateColumn', { id: tx, columnName, newValue: body[field] }, b)
        ),
        field,
        ...(field === 'outflow' || field === 'inflow' ? { hint: movedTo } : {}),
      });
  }
  if (Object.hasOwn(body, 'cleared'))
    ops.push(
      as('cleared', () => call('transactions.setCleared', { ids: [tx], cleared: body.cleared }, b))
    );
  if (ops.length === 0) throw new SchemaError('body', 'no field to update');
  return { ops };
}

export interface AssignAllow {
  overAssign: boolean;
  overspend: boolean;
}

/** The app's assignment checks (useCategoryOperations.ts:306-357) on an upsertAssignment's validated args. */
export function checkAssignment(s: Services, args: Body, allow: AssignAllow): void {
  const categoryId = args.categoryId as number;
  const month = args.month as string;
  const budgetId = args.budgetId as number;
  const current =
    s.monthlyBudgets.getMonthlyBudget(month, budgetId).find((r) => r.CategoryID === categoryId)
      ?.Assigned ?? 0;
  const diff = Number(args.amount ?? 0) - current;
  if (diff > 0 && !allow.overAssign && diff > s.monthlyBudgets.getReadyToAssign(budgetId, month)) {
    throw new SchemaError('allowOverAssign', 'assignment exceeds Ready to Assign');
  }
  if (
    diff < 0 &&
    !allow.overspend &&
    s.monthlyBudgets.checkFutureOverspending(categoryId, -diff, month, budgetId).length > 0
  ) {
    throw new SchemaError('allowOverspend', 'decrease overspends a future month');
  }
}

export function putAssigned(month: string, categoryId: string, body: Body, b: number): Plan {
  closed(body, ['amount', 'allowOverAssign', 'allowOverspend']);
  if (!Object.hasOwn(body, 'amount')) throw new SchemaError('amount');
  const allow = {
    overAssign: flag(body, 'allowOverAssign'),
    overspend: flag(body, 'allowOverspend'),
  };
  const op = call(
    'monthlyBudgets.upsertAssignment',
    { categoryId: idParam(categoryId), amount: body.amount, month },
    b
  );
  return {
    ops: [op],
    live: (s) => {
      checkAssignment(s, op.args, allow);
      return [op];
    },
  };
}

/** The app's move money (useCategoryOperations.ts:380-447); from `rta` it is a plain assignment. */
export function moveMoney(month: string, body: Body, b: number): Plan {
  closed(body, ['from', 'to', 'amount', 'allowOverAssign', 'allowOverspend']);
  if (!MONTH.test(month)) throw new SchemaError('month');
  const side = (k: 'from' | 'to'): number | 'rta' => {
    const v = body[k];
    if (v === 'rta' || (typeof v === 'number' && Number.isSafeInteger(v) && v > 0)) return v;
    throw new SchemaError(k);
  };
  const from = side('from');
  const to = side('to');
  const { amount } = body;
  if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount <= 0)
    throw new SchemaError('amount');
  if (from === to) throw new SchemaError('to', 'from equals to');
  const allow = {
    overAssign: flag(body, 'allowOverAssign'),
    overspend: flag(body, 'allowOverspend'),
  };
  return {
    ops: [],
    live: (s) => {
      assertPrecision('amount', amount, s.budgets.getBudget(b).DisplayCurrency);
      // the planning view's rows: a category without one (Income, Transfers, another budget's) takes no money
      const rows = s.monthlyBudgets.getMonthlyBudget(month, b);
      const row = (id: number, field: string) => {
        const r = rows.find((x) => x.CategoryID === id);
        if (r) return r;
        let owned = false;
        try {
          owned = s.categories.getCategory(id).BudgetID === b;
        } catch {
          // no such category
        }
        if (!owned) throw new SchemaError(field, `no category ${id} in this budget`);
        const stuck = s.monthlyBudgets.getMonthlyAssignmentValue(id, month, b) !== 0;
        throw new SchemaError(
          field,
          notAssignableMessage(s, id, false) +
            (stuck ? '. To return what is assigned there, set its assignment to 0' : '')
        );
      };
      const moved = amount;
      const assignments: Body[] = [];
      if (from === 'rta') {
        if (!allow.overAssign && amount > s.monthlyBudgets.getReadyToAssign(b, month)) {
          throw new SchemaError('allowOverAssign', 'move exceeds Ready to Assign');
        }
      } else {
        const src = row(from, 'from');
        // never a silent cap: the caller learns the move did not fit instead of reading back a smaller one
        if (amount > src.Available)
          throw new SchemaError(
            'amount',
            'the amount is more than the source category has available'
          );
        if (
          !allow.overspend &&
          s.monthlyBudgets.checkFutureOverspending(from, moved, month, b).length > 0
        ) {
          throw new SchemaError('allowOverspend', 'move overspends a future month');
        }
        assignments.push({ categoryId: from, amount: src.Assigned - moved, month });
      }
      if (to !== 'rta')
        assignments.push({ categoryId: to, amount: row(to, 'to').Assigned + moved, month });
      return [call('monthlyBudgets.batchUpsertAssignments', { assignments }, b)];
    },
  };
}
