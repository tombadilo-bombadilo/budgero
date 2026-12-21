import type { Account, GetTransactionsByAccountRow } from '@budgero/core/browser';
import {
  buildPairCandidateQuery,
  canPairWith,
  computeCounterpartAmount,
  getConversionBlocker,
  getTransactionFlow,
  type ConversionBlocker,
  type ConvertibleTransaction,
  type TransactionLinkFlags,
} from './transfer-conversion';
import { conversionReplacesCategory } from './transfer-payee-options';

/**
 * Converting several transactions of one account to transfers with one other account.
 * Each row is linked to its counterpart, gets a new one, or is skipped with a reason;
 * nothing here writes (see useBulkTransferConversion).
 */

export type BulkSkipReason =
  | ConversionBlocker
  /** A scheduled row that is not posted yet. */
  | 'projected'
  /** Deleted or moved to another account since it was selected. */
  | 'gone'
  /** More than one possible match in the other account. */
  | 'several-matches'
  /** Its only match also fits another selected row. */
  | 'shared-match'
  /** The other account has it already, but that row can't be linked (e.g. reconciled). */
  | 'locked-match'
  /** No match, and adding the other side is switched off. */
  | 'no-match'
  | 'no-rate';

/** A row in the other account that can become the other leg. */
export interface BulkMatch {
  transaction: ConvertibleTransaction;
  category: string;
  payee: string;
  amount: number;
}

export type BulkRowResult =
  | { kind: 'link'; match: BulkMatch }
  | { kind: 'create'; counterpartAmount: number }
  | { kind: 'skip'; reason: BulkSkipReason };

export interface BulkTransferRow {
  id: number;
  date: string;
  /** Payee or memo. */
  title: string;
  flow: { isOutflow: boolean; amount: number } | null;
  /** The row as stored now; null when it is gone or not posted. */
  transaction: ConvertibleTransaction | null;
  category: string;
  result: BulkRowResult;
}

export interface BulkTransferPlan {
  ownAccount: Account;
  targetAccount: Account;
  rows: BulkTransferRow[];
}

export interface BulkSelectionRow {
  id: number;
  date: string;
  title: string;
  projected: boolean;
}

/** Reads of the current data, so a plan always reflects what is stored now. */
export interface BulkTransferReader {
  /** Null when the transaction no longer exists. */
  transaction: (id: number) => (ConvertibleTransaction & { Payee?: string | null }) | null;
  /** The category name, or 'Split' for a split transaction. */
  category: (transaction: ConvertibleTransaction) => string;
  links: (id: number) => TransactionLinkFlags;
  /** IDs of non-transfer rows matching the query, nearest date first. */
  similar: (
    query: Omit<NonNullable<ReturnType<typeof buildPairCandidateQuery>>, 'plainOnly'> & {
      plainOnly: boolean;
    }
  ) => number[];
  rate: (from: string, to: string, date: string, budgetId: number) => Promise<number | null>;
  settings: { toleranceBps: number; dayWindow: number };
}

/** More rows than this in one date window are several matches either way. */
const MATCH_LIMIT = 50;

type RowOutcome =
  | { reason: BulkSkipReason }
  /** `locked`: rows that match but can't be linked. */
  | { matches: BulkMatch[]; locked: boolean; counterpartAmount: number };

type EvaluatedRow = Omit<BulkTransferRow, 'result'> & { outcome: RowOutcome };

/** Checks one selected row on its own: can it be converted, and what matches it? */
export async function evaluateBulkRow(
  selected: BulkSelectionRow,
  accounts: { ownAccount: Account; targetAccount: Account },
  reader: BulkTransferReader
): Promise<EvaluatedRow> {
  const { ownAccount, targetAccount } = accounts;
  const base = { ...selected, flow: null, transaction: null, category: '' };
  if (selected.projected) return { ...base, outcome: { reason: 'projected' } };

  const transaction = reader.transaction(selected.id);
  if (!transaction || transaction.AccountID !== ownAccount.ID) {
    return { ...base, outcome: { reason: 'gone' } };
  }
  const category = reader.category(transaction);
  const flow = getTransactionFlow(transaction);
  const row = { ...base, date: transaction.Date, flow, transaction, category };

  const blocker = getConversionBlocker({
    transaction,
    category,
    counterpart: targetAccount,
    links: reader.links(transaction.ID),
  });
  if (blocker) return { ...row, outcome: { reason: blocker } };

  const counterpartAmount = flow
    ? await computeCounterpartAmount({
        amount: flow.amount,
        ownAccount,
        counterpart: targetAccount,
        date: transaction.Date,
        budgetId: transaction.BudgetID,
        getRate: reader.rate,
      })
    : null;
  const query = counterpartAmount
    ? buildPairCandidateQuery({
        transaction,
        ownAccount,
        counterpart: targetAccount,
        counterpartAmount,
        settings: reader.settings,
      })
    : null;
  if (!query || !counterpartAmount) return { ...row, outcome: { reason: 'no-rate' } };

  const sameCurrency = ownAccount.Currency === targetAccount.Currency;
  const matches: BulkMatch[] = [];
  let locked = false;
  for (const id of reader.similar({ ...query, plainOnly: false, limit: MATCH_LIMIT })) {
    const candidate = reader.transaction(id);
    const candidateFlow = candidate && getTransactionFlow(candidate);
    if (!candidate || !candidateFlow) continue;
    // The query rounds to a cent; the two sides of one currency are the same amount.
    if (sameCurrency && candidateFlow.amount !== counterpartAmount) continue;
    const candidateCategory = reader.category(candidate);
    if (
      candidateCategory === 'Split' ||
      !canPairWith({ transaction, candidate, links: reader.links(id), sameCurrency })
    ) {
      locked = true;
      continue;
    }
    matches.push({
      transaction: candidate,
      category: candidateCategory,
      payee: candidate.Payee ?? '',
      amount: candidateFlow.amount,
    });
  }
  return { ...row, outcome: { matches, locked, counterpartAmount } };
}

/**
 * Pairs rows with candidates only where there is no choice. Rows and candidates that
 * can reach each other form a group; the group is assigned only when exactly one way
 * exists to give every row its own candidate and use every candidate. Returns the
 * candidate per row, or null for an ambiguous row.
 */
export function assignUniqueMatches(
  candidatesByRow: ReadonlyMap<number, readonly number[]>
): Map<number, number | null> {
  const rowsByCandidate = new Map<number, number[]>();
  for (const [row, candidates] of candidatesByRow) {
    for (const candidate of candidates) {
      const rows = rowsByCandidate.get(candidate);
      if (rows) rows.push(row);
      else rowsByCandidate.set(candidate, [row]);
    }
  }

  const assigned = new Map<number, number | null>();
  for (const [start, startCandidates] of candidatesByRow) {
    if (assigned.has(start) || startCandidates.length === 0) continue;

    const rows = new Set([start]);
    const candidates = new Set<number>();
    for (const row of rows) {
      for (const candidate of candidatesByRow.get(row) ?? []) {
        if (candidates.has(candidate)) continue;
        candidates.add(candidate);
        for (const other of rowsByCandidate.get(candidate) ?? []) rows.add(other);
      }
    }

    // A unique complete pairing always has a row with one candidate left: take it,
    // remove both, repeat. Getting stuck means there is more than one way.
    const taken = new Map<number, number>();
    if (rows.size === candidates.size) {
      const left = new Map([...rows].map((row) => [row, new Set(candidatesByRow.get(row))]));
      const queue = [...rows].filter((row) => left.get(row)?.size === 1);
      for (const row of queue) {
        const [candidate] = left.get(row) ?? [];
        if (candidate === undefined) break;
        taken.set(row, candidate);
        for (const other of rowsByCandidate.get(candidate) ?? []) {
          const options = left.get(other);
          if (options?.delete(candidate) && options.size === 1 && !taken.has(other)) {
            queue.push(other);
          }
        }
      }
    }
    const unique = taken.size === rows.size;
    for (const row of rows) assigned.set(row, unique ? (taken.get(row) ?? null) : null);
  }
  return assigned;
}

/** Decides what would happen to every selected row. `onStep` runs between rows. */
export async function planBulkTransfer(params: {
  selected: BulkSelectionRow[];
  ownAccount: Account;
  targetAccount: Account;
  reader: BulkTransferReader;
  onStep?: () => Promise<void>;
}): Promise<BulkTransferPlan> {
  const { selected, ownAccount, targetAccount, reader, onStep } = params;
  const evaluated: EvaluatedRow[] = [];
  for (const row of selected) {
    evaluated.push(await evaluateBulkRow(row, { ownAccount, targetAccount }, reader));
    await onStep?.();
  }

  const assigned = assignUniqueMatches(
    new Map(
      evaluated.map(({ id, outcome }) => [
        id,
        'matches' in outcome ? outcome.matches.map((match) => match.transaction.ID) : [],
      ])
    )
  );

  const resultOf = ({ id, outcome }: EvaluatedRow): BulkRowResult => {
    if ('reason' in outcome) return { kind: 'skip', reason: outcome.reason };
    const { matches, locked, counterpartAmount } = outcome;
    if (matches.length === 0) {
      return locked
        ? { kind: 'skip', reason: 'locked-match' }
        : { kind: 'create', counterpartAmount };
    }
    const match = matches.find((entry) => entry.transaction.ID === assigned.get(id));
    if (match) return { kind: 'link', match };
    return { kind: 'skip', reason: matches.length > 1 ? 'several-matches' : 'shared-match' };
  };

  return {
    ownAccount,
    targetAccount,
    rows: evaluated.map((row) => {
      const { outcome: _outcome, ...rest } = row;
      return { ...rest, result: resultOf(row) };
    }),
  };
}

/** The plan with "add the missing side" switched off: those rows are skipped. */
export function withoutCreates(plan: BulkTransferPlan): BulkTransferPlan {
  return {
    ...plan,
    rows: plan.rows.map((row) =>
      row.result.kind === 'create' ? { ...row, result: { kind: 'skip', reason: 'no-match' } } : row
    ),
  };
}

/** Whether a row still gets exactly the result the user confirmed. */
export function sameBulkResult(confirmed: BulkRowResult, current: BulkRowResult): boolean {
  if (confirmed.kind === 'link' && current.kind === 'link') {
    return (
      confirmed.match.transaction.ID === current.match.transaction.ID &&
      confirmed.match.amount === current.match.amount
    );
  }
  if (confirmed.kind === 'create' && current.kind === 'create') {
    return confirmed.counterpartAmount === current.counterpartAmount;
  }
  return false;
}

/** Whether a planned row still holds right before it is written. */
export function rowStillHolds(result: BulkRowResult, outcome: RowOutcome): boolean {
  if ('reason' in outcome) return false;
  if (result.kind === 'create') {
    return (
      outcome.matches.length === 0 &&
      !outcome.locked &&
      outcome.counterpartAmount === result.counterpartAmount
    );
  }
  return (
    result.kind === 'link' &&
    outcome.matches.some(
      (match) =>
        match.transaction.ID === result.match.transaction.ID && match.amount === result.match.amount
    )
  );
}

export interface BulkTransferTotals {
  link: number;
  create: number;
  skip: number;
  /** Change of the target account's balance, in its currency. The source never changes. */
  targetChange: number;
  /** Rows whose own or linked category becomes Transfers. */
  replacedCategories: number;
}

export function summarizeBulkTransfer(plan: BulkTransferPlan): BulkTransferTotals {
  const totals = { link: 0, create: 0, skip: 0, targetChange: 0, replacedCategories: 0 };
  const ownOnBudget = Boolean(plan.ownAccount.OnBudget);
  const targetOnBudget = Boolean(plan.targetAccount.OnBudget);
  const replaces = (transaction: ConvertibleTransaction | null, category: string) =>
    transaction !== null &&
    conversionReplacesCategory(
      {
        Category: category,
        CategoryID: transaction.CategoryID,
        AccountOnBudget: ownOnBudget,
      },
      targetOnBudget
    );
  for (const { result, flow, transaction, category } of plan.rows) {
    totals[result.kind] += 1;
    if (result.kind === 'skip') continue;
    if (result.kind === 'create') {
      totals.targetChange += flow?.isOutflow ? result.counterpartAmount : -result.counterpartAmount;
    }
    if (
      replaces(transaction, category) ||
      (result.kind === 'link' && replaces(result.match.transaction, result.match.category))
    ) {
      totals.replacedCategories += 1;
    }
  }
  return totals;
}

export type BulkTransferAction =
  | { kind: 'bulk'; accountId: number; transactionIds: number[] }
  /** Offered, but it needs a selection from one account. */
  | { kind: 'mixed-accounts' };

/**
 * Whether several selected rows can go through the bulk conversion. Ask only when the
 * selection is not a single row or a linkable pair (getTransferToolbarAction).
 */
export function getBulkTransferAction(params: {
  selectedTransactions: GetTransactionsByAccountRow[];
  accounts: Account[];
  fallbackAccountId?: number | null;
}): BulkTransferAction | null {
  const { selectedTransactions, accounts, fallbackAccountId } = params;
  if (selectedTransactions.length < 2) return null;
  if (selectedTransactions.every((row) => row.TransferID?.trim())) return null;

  const accountIds = new Set(
    selectedTransactions.map((row) => row.AccountID ?? fallbackAccountId ?? null)
  );
  const [accountId] = accountIds;
  if (accountIds.size > 1) {
    return accounts.filter((account) => !account.Archived).length > 1
      ? { kind: 'mixed-accounts' }
      : null;
  }
  if (!accountId || !accounts.some((account) => !account.Archived && account.ID !== accountId)) {
    return null;
  }
  return { kind: 'bulk', accountId, transactionIds: selectedTransactions.map((row) => row.ID) };
}
