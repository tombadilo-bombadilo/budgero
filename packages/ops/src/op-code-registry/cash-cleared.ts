/**
 * Rows in a Cash account start cleared: there is no bank that could confirm
 * them later. Only the originating device decides (op `prepare`), and only for
 * calls that don't say themselves, so ops already logged replay as before.
 *
 * Calls that create one row carry it as `cleared`. Calls whose rows only exist
 * after they ran (posted templates, copies, split-transfer mirrors, opening
 * balances) carry CLEAR_CASH_ARG instead and clear those rows as their last
 * step; builds before format 10 ignore the arg, so it asks for that format.
 */
import { AccountTypeEnum, type Services } from '@budgero/core/browser';
import { CLEAR_CASH_ARG } from '../legacy-format';
import { S } from './shared';

type Args = Record<string, unknown>;

export function isCashAccount(accountId: unknown): boolean {
  const id = Number(accountId);
  if (!Number.isSafeInteger(id) || id <= 0) return false;
  try {
    return isCashType(S().accounts!.getAccount(id).Type);
  } catch {
    return false;
  }
}

export const isCashType = (type: unknown): boolean =>
  typeof type === 'string' && type.toLowerCase() === AccountTypeEnum.CASH.toLowerCase();

/** `args` (one new row, or one transfer leg) with `cleared` set for a Cash account. */
export function withCashCleared<T extends Args>(args: T): T {
  return args && args.cleared == null && isCashAccount(args.accountId)
    ? { ...args, cleared: true }
    : args;
}

/** `args` marked when one of the accounts its new rows land in is a Cash account. */
export function withClearCash(args: Args, accountIds: () => unknown[]): Args {
  if (args[CLEAR_CASH_ARG] !== undefined) return args;
  try {
    return accountIds().some(isCashAccount) ? { ...args, [CLEAR_CASH_ARG]: true } : args;
  } catch {
    // Something the op itself reports (e.g. a deleted row).
    return args;
  }
}

/** Last step of a marked call: clears those of its new rows that are in Cash accounts. */
export function clearCashRows(args: Args, rowIds: () => (number | null | undefined)[]): void {
  if (args[CLEAR_CASH_ARG] !== true) return;
  const transactions = S().transactions as Services['transactions'];
  const cash = rowIds().filter(
    (id): id is number =>
      typeof id === 'number' && isCashAccount(transactions.getTransactionByID(id).AccountID)
  );
  if (cash.length) transactions.setTransactionsCleared(cash, true);
}
