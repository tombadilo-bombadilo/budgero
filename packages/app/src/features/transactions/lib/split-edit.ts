/**
 * Save rules shared by the two editors of an existing transaction's splits:
 * the desktop SplitDetailsDialog and the mobile card
 * (useMobileTransactionCardState). Each editor keeps its own line ids and its
 * own way of writing a changed parent total. All amounts are exact integer
 * milliunits.
 */
import type { Account, GetTransactionsByAccountRow } from '@budgero/core/browser';
import {
  missingReceivedMessage,
  needsReceivedAmount,
  splitLineCategoryMode,
  type SplitLineCategoryMode,
  type SplitTransferAccount,
} from './split-transfer';

/** The fields of an edited split line that the save rules read. */
export interface EditedSplitLine {
  category_id: number | null;
  transfer_account_id?: number | null;
  memo: string;
  payee: string;
  inflow: number;
  outflow: number;
  /** Cross-currency transfer lines: what the other account received (its currency). */
  received_amount?: number | null;
  /** The received amount follows the line amount (estimated) until one is typed. */
  received_auto?: boolean;
  /** The line amount a loaded received amount belongs to. */
  received_base?: number | null;
}

type TransferField = Pick<EditedSplitLine, 'transfer_account_id'>;

/** Per-line transfer rules, bound to the budget's accounts and the parent's own account. */
export function splitLineTransfers(accounts: readonly Account[], ownAccount: Account | undefined) {
  const accountById = (id: number | null | undefined) =>
    id ? accounts.find((account) => account.ID === Number(id)) : undefined;
  /** The account a cross-currency transfer line sends to (it asks what was received). */
  const receivedTarget = (line: TransferField): SplitTransferAccount | undefined => {
    const target = accountById(line.transfer_account_id);
    return target && needsReceivedAmount(ownAccount?.Currency, target) ? target : undefined;
  };
  const categoryMode = (line: TransferField | undefined): SplitLineCategoryMode =>
    splitLineCategoryMode(ownAccount, accountById(line?.transfer_account_id));
  // Only an amount the user typed (or entered before) is sent and pinned; an
  // estimate leaves the mirror to the usual conversion.
  const receivedOf = (line: EditedSplitLine) =>
    receivedTarget(line) && line.received_auto === false ? (line.received_amount ?? null) : null;
  /** Why Save waits: a cross-currency transfer line has no amount for the other side. */
  const missingReceived = (lines: readonly EditedSplitLine[] | null | undefined) => {
    const line = lines?.find(
      (candidate) => receivedTarget(candidate) && !(Number(candidate.received_amount) > 0)
    );
    return line ? missingReceivedMessage(receivedTarget(line)!, Number(line.inflow) > 0) : null;
  };
  return { receivedTarget, categoryMode, receivedOf, missingReceived };
}

export const splitLinesNet = (lines: readonly Pick<EditedSplitLine, 'inflow' | 'outflow'>[]) =>
  lines.reduce((sum, line) => sum + (Number(line.inflow) || 0) - (Number(line.outflow) || 0), 0);

/** A line is an inflow or an outflow, never both and never zero. */
export const isOneSidedSplitLine = (line: Pick<EditedSplitLine, 'inflow' | 'outflow'>) =>
  (Number(line.inflow) > 0 && Number(line.outflow) === 0) ||
  (Number(line.outflow) > 0 && Number(line.inflow) === 0);

/**
 * The parent amount a save must write so it matches its lines, or undefined
 * while the parent already nets to `targetNet`.
 */
export function splitParentTotalChange(
  transaction: GetTransactionsByAccountRow,
  amountCurrency: 'converted' | 'native',
  targetNet: number
): { inflow: number; outflow: number } | undefined {
  const currentParentInflow =
    amountCurrency === 'native'
      ? (transaction.InflowNative ?? transaction.InflowConverted ?? 0)
      : transaction.InflowConverted || 0;
  const currentParentOutflow =
    amountCurrency === 'native'
      ? (transaction.OutflowNative ?? transaction.OutflowConverted ?? 0)
      : transaction.OutflowConverted || 0;
  return currentParentInflow - currentParentOutflow !== targetNet
    ? {
        inflow: targetNet >= 0 ? targetNet : 0,
        outflow: targetNet >= 0 ? 0 : Math.abs(targetNet),
      }
    : undefined;
}

/** The lines as the split save ops take them. */
export function prepareSplitLines<L extends EditedSplitLine>(
  lines: readonly L[],
  rules: {
    categoryMode: (line: L) => SplitLineCategoryMode;
    receivedOf: (line: L) => number | null;
  }
) {
  return lines.map((line, idx) => ({
    // A transfer between on-budget accounts sends no category: the core sets a
    // loan payment's, any other one has none.
    category_id: rules.categoryMode(line) === 'transfer-locked' ? null : (line.category_id ?? null),
    transfer_account_id: line.transfer_account_id ?? null,
    memo: line.memo ?? '',
    payee: line.payee ?? '',
    inflow: Number(line.inflow) || 0,
    outflow: Number(line.outflow) || 0,
    order_index: idx,
    received_amount: rules.receivedOf(line),
  }));
}
