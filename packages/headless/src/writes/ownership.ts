// Budget ownership: every id an op references must belong to the configured budget, looked up
// through core services on the live DB. Run on the copy validateArgs returned.
import type { Services } from '@budgero/core/browser';
import { SchemaError, shapeOf, walkShape, type RefKind } from './schemas.js';

/** The budget the row belongs to, or undefined when it does not exist. */
function budgetOf(s: Services, kind: RefKind, id: number, budgetId: number): number | undefined {
  try {
    switch (kind) {
      case 'tx':
        return s.transactions.getTransactionByID(id).BudgetID;
      case 'account':
        return s.accounts.getAccount(id).BudgetID;
      case 'category':
        return s.categories.getCategory(id).BudgetID;
      case 'group':
        return s.categories.getCategoryGroup(id).BudgetID;
      case 'label':
        return s.labels.getLabelById(id, budgetId).BudgetID; // looked up within budgetId
      case 'recurring':
        return s.recurring.getRecurringTransaction(id, { includeInactive: true }).budgetId;
      case 'rule':
        return s.rules.getRule(id).budgetId;
      case 'budget':
        return id;
    }
  } catch {
    return undefined; // not found
  }
}

const NOUN: Record<RefKind, string> = {
  tx: 'transaction',
  account: 'account',
  category: 'category',
  group: 'category group',
  label: 'label',
  recurring: 'recurring transaction',
  rule: 'rule',
  budget: 'budget',
};

type Line = { transferAccountId?: number | null; inflow?: number; outflow?: number };
interface Template {
  accountId: number;
  toAccountId: number | null;
  amount: number;
  direction: string;
}

/** Core's template-level split checks (recurring/index.ts:389-410 checkKeptSplits, :464-471): a transfer has no
 * lines, no line transfers to the template's account, the lines sum to the signed amount. Core throws in apply. */
function splitsFit(t: Template, lines: Line[] | null | undefined): boolean {
  if (!lines?.length) return true;
  if (t.toAccountId != null) return false;
  if (lines.some((l) => l.transferAccountId != null && l.transferAccountId === t.accountId))
    return false;
  const net = lines.reduce((n, l) => n + (l.inflow ?? 0) - (l.outflow ?? 0), 0);
  return net === (t.direction === 'inflow' ? t.amount : -t.amount);
}

/** recurring.create / recurring.update against the template they leave (core recurring/index.ts:584, 692-722). */
function assertRecurringTemplate(op: string, args: Record<string, unknown>, s: Services): void {
  if (op === 'recurring.create') {
    const i = args.input as Record<string, unknown>;
    const t: Template = {
      accountId: i.accountId as number,
      toAccountId: (i.toAccountId as number | null) ?? null,
      amount: i.amount as number,
      direction: i.direction as string,
    };
    if (t.toAccountId != null && t.toAccountId === t.accountId)
      throw new SchemaError('input.toAccountId');
    if (!splitsFit(t, i.splits as Line[] | null | undefined)) throw new SchemaError('input.splits');
    return;
  }
  if (op !== 'recurring.update') return;
  const p = args.patch as Record<string, unknown>;
  const existing = s.recurring.getRecurringTransaction(args.id as number, {
    includeInactive: true,
  });
  const t: Template = {
    accountId: p.accountId !== undefined ? (p.accountId as number) : existing.accountId,
    toAccountId:
      p.toAccountId !== undefined
        ? ((p.toAccountId as number | null) ?? null)
        : existing.toAccountId,
    amount: p.amount !== undefined ? (p.amount as number) : existing.amount,
    direction: (p.direction as string | undefined) ?? existing.direction,
  };
  if (t.toAccountId != null && t.toAccountId === t.accountId)
    throw new SchemaError(p.toAccountId !== undefined ? 'patch.toAccountId' : 'patch.accountId');
  // core keeps the existing lines when the patch omits them or sends them back unchanged (an undo)
  const keeps =
    p.splits === undefined ||
    (existing.splits != null && JSON.stringify(p.splits) === JSON.stringify(existing.splits));
  if (!keeps) {
    if (!splitsFit(t, p.splits as Line[] | null)) throw new SchemaError('patch.splits');
  } else if (!splitsFit(t, existing.splits)) {
    const culprit = ['toAccountId', 'accountId', 'amount', 'direction'].find(
      (k) => p[k] !== undefined
    );
    throw new SchemaError(culprit ? `patch.${culprit}` : 'patch');
  }
}

/** One direction per leg, opposite directions, equal amounts within one currency (decided 27/11/2026). Core accepts
 * any two legs (transactions.ts:825-887): a 0, missing or unequal destination loses money from the budget. */
function assertTransferLegs(args: Record<string, unknown>, s: Services): void {
  const src = args.source as Line & { accountId: number };
  const dst = args.destination as Line & { accountId: number };
  const out = (l: Line) => (l.outflow ?? 0) > 0;
  const into = (l: Line) => (l.inflow ?? 0) > 0;
  if (out(src) === into(src))
    throw new SchemaError('source', 'source needs exactly one of inflow/outflow');
  if (out(dst) === into(dst) || out(src) !== into(dst))
    throw new SchemaError('destination', 'destination must move the money the other way');
  const amount = (l: Line) => (out(l) ? l.outflow! : l.inflow!);
  if (
    s.accounts.getAccount(src.accountId).Currency ===
      s.accounts.getAccount(dst.accountId).Currency &&
    amount(src) !== amount(dst)
  ) {
    throw new SchemaError('destination', 'same-currency legs must carry the same amount');
  }
}

export function assertOwnership(
  op: string,
  args: Record<string, unknown>,
  services: Services,
  budgetId: number
): void {
  walkShape(shapeOf(op, args), args, '', budgetId, (path, kind, id) => {
    const owner = budgetOf(services, kind, id, budgetId);
    if (owner === undefined) throw new SchemaError(path, `no ${NOUN[kind]} ${id}`);
    if (owner !== budgetId)
      throw new SchemaError(
        path,
        `${NOUN[kind]} ${id} is in another budget, not budget ${budgetId}`
      );
  });
  assertRecurringTemplate(op, args, services);
  if (op === 'transactions.addTransfer') assertTransferLegs(args, services);
  // A transfer leg (or split mirror) moved alone can land on its partner's account or rescale across currencies:
  // the app edits those through the closed transfer ops, so the headless refuses it (decided 01/12/2026).
  if (op === 'transactions.updateColumn' && args.columnName === 'AccountID') {
    const row = services.transactions.getTransactionByID(args.id as number);
    if (row.TransferID) {
      const other = services.transactions
        .getTransactionsByTransferID(row.TransferID)
        .find((l) => l.ID !== row.ID);
      throw new SchemaError(
        'newValue',
        other && other.AccountID === args.newValue
          ? `transaction ${row.ID} is one side of a transfer and that account is the other side: a transfer needs two different accounts. Delete the transfer instead (both sides go)`
          : `transaction ${row.ID} is one side of a transfer and cannot move to another account on its own. Delete the transfer and add a new one between the right accounts`
      );
    }
    // the registry's prepare (rejectMoveIntoTransferTarget) would throw after earlier PATCH ops landed
    if (
      args.newValue !== row.AccountID &&
      services.splits.getSplits(row.ID).some((l) => l.TransferAccountID === args.newValue)
    ) {
      throw new SchemaError(
        'newValue',
        `a split line of transaction ${row.ID} transfers to that account: a transaction cannot transfer to its own account`
      );
    }
  }
  if (op === 'transactions.deleteByRef') {
    // The row a push reference resolves to (domains/transactions.ts:1247); a miss is a no-op delete.
    const tx = services.importHistory.duplicates.findOperation(`push:${String(args.messageId)}`);
    if (tx !== undefined && budgetOf(services, 'tx', tx, budgetId) !== budgetId)
      throw new SchemaError('messageId');
  }
}
