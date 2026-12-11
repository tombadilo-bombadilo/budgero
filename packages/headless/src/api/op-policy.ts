// Op policy tiers. Exact registry names; unlisted => closed.
export type OpTier = 'allowed' | 'destructive' | 'closed';

const allowed = [
  'transactions.add',
  'transactions.addTransfer',
  'transactions.updateColumn',
  'transactions.delete',
  'transactions.setCleared',
  'transactions.saveSplits',
  'monthlyBudgets.upsertAssignment',
  'categories.create',
  'categories.updateName',
  'categoryGroups.create',
  'categoryGroups.update',
  'categories.moveToNewGroup',
  'accounts.create',
  'accounts.update',
  'accounts.setArchived',
  'payees.add',
  'recurring.create',
  'recurring.update',
] as const;

const destructive = [
  'budgets.delete',
  'accounts.delete',
  'transactions.deleteBatch',
  'transactions.batchEdit',
  'transactions.reassign',
  'transactions.reconcile',
  'transactions.deleteByRef',
  'payees.rename',
  'payees.deleteMany',
  'payees.removeUnused',
  'categories.deleteAndReassign',
  'categoryGroups.delete',
  'categoryGroups.deleteAndReassign',
  'monthlyBudgets.batchUpsertAssignments',
  'rules.create',
  'rules.update',
  'rules.execute',
] as const;

/** Whole families closed by prefix. */
export const CLOSED_PREFIXES = [
  'history.',
  'importHistory.',
  'bankSync.',
  'chat.',
  'llmSettings.',
] as const;

// Individually named closed ops (reorder ops, transfer edit/delete ops, etc.).
const closed = [
  'transactions.import',
  'transactions.moveToNewCategory',
  'transactions.moveToNewAccount',
  'monthlyBudgets.updateAssignment',
  'monthlyBudgets.reassignAssignment',
  'transactions.deleteTransfer',
  'transactions.updateTransferAmounts',
  'transactions.updateTransferRate',
  'accounts.reorder',
  'categories.reorder',
  'categoryGroups.reorder',
  'customDashboardWidgets.reorder',
  'customDashboards.reorder',
] as const;

export const OP_POLICY: {
  allowed: readonly string[];
  destructive: readonly string[];
  closed: readonly string[];
} = {
  allowed,
  destructive,
  closed,
};

export function tierOf(op: string): OpTier {
  if (CLOSED_PREFIXES.some((p) => op.startsWith(p))) return 'closed';
  if (allowed.includes(op as never)) return 'allowed';
  if (destructive.includes(op as never)) return 'destructive';
  return 'closed';
}

/** Registry ops in no explicit tier (informational: they are closed by default). */
export function opsInNoTier(known: Iterable<string>): string[] {
  const listed = new Set<string>([...allowed, ...destructive, ...closed]);
  return [...known].filter((o) => !listed.has(o) && !CLOSED_PREFIXES.some((p) => o.startsWith(p)));
}
