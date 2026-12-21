import type { Account } from '@budgero/core/browser';
import { getExchangeRate } from '@entities/currency/lib/currency-utils';
import { executeSpaceMutation } from '@shared/runtime/mutation-router';
import type { AppRuntime } from '@shared/runtime/app-runtime';
import { generateTransferId } from '@features/transactions/ui/add-transaction/add-transaction.utils';
import {
  buildConvertToTransferArgs,
  getTransactionFlow,
  type AddTransferArgs,
  type ConvertibleTransaction,
  type NamedCategory,
} from '@features/transactions/lib/transfer-conversion';

export const DEFAULT_PAIR_SETTINGS = { toleranceBps: 100, dayWindow: 7 };

export type ConversionRuntime = Pick<
  AppRuntime,
  'services' | 'getActiveSpaceId' | 'mutationsRouter'
>;

export interface ConversionContext {
  runtime: ConversionRuntime;
  categories: NamedCategory[];
  budgetId: number;
  budgetCurrency?: string;
}

export interface ConversionInput {
  transaction: ConvertibleTransaction;
  category: string;
  ownAccount: Account;
  targetAccount: Account;
  /** Link this row, already in the target account, as the other leg. */
  pair?: { transaction: ConvertibleTransaction; category: string };
  /** Amount of the new leg when nothing is linked. */
  counterpartAmount?: number;
}

export interface PreparedConversion {
  transactionId: number;
  pairId: number | null;
  transferArgs: AddTransferArgs;
}

/** Reads everything one conversion needs (rates, import identities) before it writes. */
export async function prepareTransferConversion(
  { runtime, categories, budgetId, budgetCurrency }: ConversionContext,
  { transaction, category, ownAccount, targetAccount, pair, counterpartAmount }: ConversionInput
): Promise<PreparedConversion> {
  const services = runtime.services();
  const identities = (id: number) => services.importHistory?.duplicates.identities(id) ?? [];

  // The outflow side's currency to the budget currency, only needed to pin the
  // budget rate when neither leg is in the budget currency.
  let sourceToBudgetRate: number | null = null;
  if (
    pair &&
    budgetCurrency &&
    ownAccount.Currency !== targetAccount.Currency &&
    ownAccount.Currency !== budgetCurrency &&
    targetAccount.Currency !== budgetCurrency
  ) {
    const isOutflow = Boolean(getTransactionFlow(transaction)?.isOutflow);
    sourceToBudgetRate = await getExchangeRate(
      (isOutflow ? ownAccount : targetAccount).Currency,
      budgetCurrency,
      (isOutflow ? transaction : pair.transaction).Date,
      budgetId
    );
  }

  return {
    transactionId: transaction.ID,
    pairId: pair?.transaction.ID ?? null,
    transferArgs: buildConvertToTransferArgs({
      transaction,
      category,
      ownAccount,
      counterpart: targetAccount,
      categories,
      transferId: generateTransferId(),
      importIdentities: identities(transaction.ID),
      ...(pair
        ? {
            budgetCurrency,
            sourceToBudgetRate,
            pairWith: { ...pair, importIdentities: identities(pair.transaction.ID) },
          }
        : { counterpartAmount }),
    }),
  };
}

/**
 * Deletes the converted row (and the linked one) and adds the transfer from the
 * in-memory copies. Run it inside an undo group. In a `batch` the caller refreshes
 * the queries once at the end.
 */
export async function runTransferConversion(
  runtime: ConversionRuntime,
  { transactionId, pairId, transferArgs }: PreparedConversion,
  { batch = false }: { batch?: boolean } = {}
): Promise<void> {
  const meta = batch ? { skipInvalidate: true, deferRuleInvalidation: true } : {};
  await executeSpaceMutation(runtime, {
    op: 'transactions.delete',
    payload: { id: transactionId },
    meta: { ...meta, label: 'convertToTransfer.delete' },
  });
  if (pairId !== null) {
    await executeSpaceMutation(runtime, {
      op: 'transactions.delete',
      payload: { id: pairId },
      meta: { ...meta, label: 'convertToTransfer.deletePair' },
    });
  }
  await executeSpaceMutation(runtime, {
    op: 'transactions.addTransfer',
    payload: { ...transferArgs },
    meta: { ...meta, label: 'convertToTransfer.addTransfer' },
  });
}
