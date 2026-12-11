import * as React from 'react';
import { useLingui } from '@lingui/react/macro';
import { toast } from 'sonner';
import type {
  Account,
  GetTransactionsByAccountRow,
  TransferLinkCandidate,
} from '@budgero/core/browser';
import { useCategories } from '@entities/category/api/useCategories';
import { getExchangeRate } from '@entities/currency/lib/currency-utils';
import { executeSpaceMutation } from '@shared/runtime/mutation-router';
import { useRuntime } from '@shared/runtime/runtime-provider';
import { useUiStore } from '@shared/store/useUiStore';
import { runUndoGroup } from '@shared/mutations/UndoStore';
import { generateTransferId } from '@features/transactions/ui/add-transaction/add-transaction.utils';
import { isLinkedTransferRow } from '@features/transactions/lib/transfer-payee-options';
import {
  buildConvertToTransferArgs,
  buildRevertToTransactionArgs,
  canPairWith,
  computeCounterpartAmount,
  getConversionBlocker,
  getRevertBlocker,
  getTransactionFlow,
  rankTransferLinkCandidates,
  type ConversionBlocker,
  type ConvertibleTransaction,
} from '@features/transactions/lib/transfer-conversion';
import {
  ConvertToTransferDialog,
  type TargetAccountData,
  type TransferConversionChoice,
  type TransferConversionSource,
} from '@features/transactions/ui/ConvertToTransferDialog';
import type { TransferConversionCallOptions } from './transfer-conversion-context';

interface UseTransferConversionOptions {
  rows: GetTransactionsByAccountRow[];
  accounts: Account[];
}

interface ConversionSession {
  source: TransferConversionSource;
  initialTargetAccountId: number | null;
  initialCandidate: TransferLinkCandidate | null;
  onSuccess?: () => void;
}

const DEFAULT_PAIR_SETTINGS = { toleranceBps: 100, dayWindow: 7 };

/**
 * Converts a transaction into a transfer (either linking an existing opposite-side
 * transaction in a target account or creating a new leg) and reverts transfers back
 * to plain transactions, composed from existing ops inside a single undo group:
 *
 * - convert / link: delete the converted row (and the linked row, when pairing), then
 *   `transactions.addTransfer` from the in-memory copies (preserving row IDs, dates,
 *   cleared states, rate overrides, and import provenance);
 * - revert: `transactions.deleteTransfer`, then `transactions.add` a plain row from
 *   each leg (same IDs and import provenance), so no side is lost: a linked side
 *   can be a row the bank reported.
 */
export function useTransferConversion({ rows, accounts }: UseTransferConversionOptions) {
  const { t } = useLingui();
  const runtime = useRuntime();
  const budgetId = useUiStore(
    (state) => state.selectedAccount?.BudgetID || state.selectedBudget?.ID || 0
  );
  const budgetCurrency = useUiStore((state) => state.selectedBudget?.DisplayCurrency);
  const { data: categories = [] } = useCategories(budgetId);
  const [session, setSession] = React.useState<ConversionSession | null>(null);
  const [isPending, setIsPending] = React.useState(false);
  const [isSubmitting, setIsSubmitting] = React.useState(false);

  const blockerMessage = React.useCallback(
    (blocker: ConversionBlocker): string => {
      switch (blocker) {
        case 'already-transfer':
          return t`This transaction is already a transfer.`;
        case 'not-a-transfer':
          return t`This isn't a simple two-sided transfer, so it can't be converted back.`;
        case 'reconciled':
          return t`Reconciled transactions can't be converted.`;
        case 'split':
          return t`Split transactions can't be converted to a transfer.`;
        case 'no-amount':
          return t`This transaction has no single amount to transfer.`;
        case 'same-account':
          return t`Pick a different account.`;
        case 'archived-account':
          return t`Archived accounts can't be part of a transfer.`;
        case 'warranty':
          return t`It is linked to a warranty, and that link would be lost.`;
        case 'recurring-occurrence':
          return t`It is linked to a recurring transaction, and that link would be lost.`;
        case 'bank-review':
          return t`It is waiting in a bank sync review, and that link would be lost.`;
      }
    },
    [t]
  );

  const resolveCategoryName = React.useCallback(
    (transaction: ConvertibleTransaction, row?: GetTransactionsByAccountRow): string => {
      if (row?.Category) return row.Category;
      return categories.find((c) => c.ID === transaction.CategoryID)?.Name ?? '';
    },
    [categories]
  );

  const loadSource = React.useCallback(
    async (
      transactionId: number,
      counterpartAccountId?: number
    ): Promise<TransferConversionSource | null> => {
      const row = rows.find((candidate) => candidate.ID === transactionId);
      const counterpart =
        counterpartAccountId !== undefined
          ? accounts.find((account) => account.ID === counterpartAccountId)
          : null;
      if (counterpartAccountId !== undefined && !counterpart) return null;

      const fail = (description: string) => {
        toast.error(t`Couldn't convert to a transfer`, { description });
        return null;
      };

      const services = runtime.services();
      const transaction = (await services.transactions.getTransactionByID(
        transactionId
      )) as ConvertibleTransaction & { Payee?: string | null };
      const categoryName = resolveCategoryName(transaction, row);
      const links = await services.transactions.getTransactionLinks(transactionId);
      const blocker = getConversionBlocker({
        transaction,
        category: categoryName,
        counterpart,
        links,
      });
      if (blocker) return fail(blockerMessage(blocker));

      const ownAccount = accounts.find((account) => account.ID === transaction.AccountID);
      const flow = getTransactionFlow(transaction);
      if (!ownAccount || !flow) return null;

      return {
        transaction,
        ownAccount,
        flow,
        payee: row?.Payee ?? transaction.Payee ?? '',
        categoryName,
      };
    },
    [accounts, blockerMessage, resolveCategoryName, rows, runtime, t]
  );

  const requestConversion = React.useCallback(
    async (
      transactionId: number,
      counterpartAccountId?: number,
      options?: TransferConversionCallOptions
    ) => {
      const row = rows.find((candidate) => candidate.ID === transactionId);
      if ((row && isLinkedTransferRow(row)) || isPending) return;

      setIsPending(true);
      try {
        const source = await loadSource(transactionId, counterpartAccountId);
        if (!source) return;
        setSession({
          source,
          initialTargetAccountId: counterpartAccountId ?? null,
          initialCandidate: null,
          onSuccess: options?.onSuccess,
        });
      } catch (error) {
        toast.error(t`Couldn't convert to a transfer`, {
          description: error instanceof Error ? error.message : undefined,
        });
      } finally {
        setIsPending(false);
      }
    },
    [isPending, loadSource, rows, t]
  );

  const requestLinkPair = React.useCallback(
    async (
      primaryTransactionId: number,
      secondaryTransactionId: number,
      options?: TransferConversionCallOptions
    ) => {
      if (isPending || primaryTransactionId === secondaryTransactionId) return;

      setIsPending(true);
      try {
        const services = runtime.services();
        const secondaryTx = (await services.transactions.getTransactionByID(
          secondaryTransactionId
        )) as ConvertibleTransaction & { Payee?: string | null };
        const secondaryRow = rows.find((candidate) => candidate.ID === secondaryTransactionId);
        const secondaryCategory = resolveCategoryName(secondaryTx, secondaryRow);
        const secondaryAccount = accounts.find((account) => account.ID === secondaryTx.AccountID);
        if (!secondaryAccount) return;

        const source = await loadSource(primaryTransactionId, secondaryAccount.ID);
        if (!source) return;

        const secondaryLinks =
          await services.transactions.getTransactionLinks(secondaryTransactionId);
        const secondaryBlocker = getConversionBlocker({
          transaction: secondaryTx,
          category: secondaryCategory,
          counterpart: source.ownAccount,
          links: secondaryLinks,
        });
        if (secondaryBlocker) {
          toast.error(t`Couldn't link transactions`, {
            description: blockerMessage(secondaryBlocker),
          });
          return;
        }

        const sameCurrency = source.ownAccount.Currency === secondaryAccount.Currency;
        if (
          !canPairWith({
            transaction: source.transaction,
            candidate: secondaryTx,
            links: secondaryLinks,
            sameCurrency,
          })
        ) {
          toast.error(t`Couldn't link transactions`, {
            description: sameCurrency
              ? t`Both transactions must be in different accounts with opposite directions and matching amounts.`
              : t`Both transactions must be in different accounts with opposite directions.`,
          });
          return;
        }

        const secondaryFlow = getTransactionFlow(secondaryTx);
        if (!secondaryFlow) return;

        setSession({
          source,
          initialTargetAccountId: secondaryAccount.ID,
          initialCandidate: {
            ID: secondaryTx.ID,
            Date: secondaryTx.Date,
            Payee: secondaryRow?.Payee ?? secondaryTx.Payee ?? '',
            Memo: secondaryTx.Memo ?? '',
            Category: secondaryCategory,
            AmountNative: secondaryFlow.amount,
            Cleared: Boolean(secondaryTx.Cleared),
          },
          onSuccess: options?.onSuccess,
        });
      } catch (error) {
        toast.error(t`Couldn't link transactions`, {
          description: error instanceof Error ? error.message : undefined,
        });
      } finally {
        setIsPending(false);
      }
    },
    [accounts, blockerMessage, isPending, loadSource, resolveCategoryName, rows, runtime, t]
  );

  const loadTargetData = React.useCallback(
    async (targetAccount: Account, search: string): Promise<TargetAccountData> => {
      if (!session) return { counterpartAmount: null, candidates: [] };
      const { source } = session;
      const services = runtime.services();
      const sameCurrency = source.ownAccount.Currency === targetAccount.Currency;

      const [counterpartAmount, settings] = await Promise.all([
        computeCounterpartAmount({
          amount: source.flow.amount,
          ownAccount: source.ownAccount,
          counterpart: targetAccount,
          date: source.transaction.Date,
          budgetId: source.transaction.BudgetID,
          getRate: getExchangeRate,
        }),
        services.userMeta?.getDuplicateHintSettings?.() ?? Promise.resolve(DEFAULT_PAIR_SETTINGS),
      ]);

      const rawCandidates = services.transactions.findTransferLinkCandidates({
        accountId: targetAccount.ID,
        direction: source.flow.isOutflow ? 'inflow' : 'outflow',
        referenceDate: source.transaction.Date.slice(0, 10),
        ...(sameCurrency ? { exactAmountNative: source.flow.amount } : {}),
        ...(search.trim() ? { search } : {}),
        limit: 50,
      });

      const candidates = rankTransferLinkCandidates({
        candidates: rawCandidates,
        referenceDate: source.transaction.Date,
        sameCurrency,
        expectedAmount: sameCurrency ? source.flow.amount : counterpartAmount,
        settings: settings ?? DEFAULT_PAIR_SETTINGS,
      });

      return { counterpartAmount, candidates };
    },
    [runtime, session]
  );

  const handleConfirm = React.useCallback(
    async (choice: TransferConversionChoice): Promise<boolean> => {
      if (!session) return false;
      const { source, onSuccess } = session;
      setIsSubmitting(true);
      try {
        const services = runtime.services();
        const freshTransaction = (await services.transactions.getTransactionByID(
          source.transaction.ID
        )) as ConvertibleTransaction;
        const freshLinks = await services.transactions.getTransactionLinks(source.transaction.ID);
        const blocker = getConversionBlocker({
          transaction: freshTransaction,
          category: source.categoryName,
          counterpart: choice.targetAccount,
          links: freshLinks,
        });
        if (blocker) {
          toast.error(t`Couldn't convert to a transfer`, { description: blockerMessage(blocker) });
          return false;
        }

        const transferId = generateTransferId();
        const importIdentities =
          services.importHistory?.duplicates.identities(freshTransaction.ID) ?? [];

        if (choice.mode === 'link') {
          const candidate = (await services.transactions.getTransactionByID(
            choice.candidateId
          )) as ConvertibleTransaction;
          const candidateLinks = await services.transactions.getTransactionLinks(
            choice.candidateId
          );
          const sameCurrency = source.ownAccount.Currency === choice.targetAccount.Currency;
          if (
            !canPairWith({
              transaction: freshTransaction,
              candidate,
              links: candidateLinks,
              sameCurrency,
            })
          ) {
            toast.error(t`Couldn't link transactions`, {
              description: t`The selected transaction can no longer be linked as a transfer.`,
            });
            return false;
          }

          // The outflow side's currency to the budget currency, only needed to pin the
          // budget rate when neither leg is in the budget currency.
          const outflowAccount = source.flow.isOutflow ? source.ownAccount : choice.targetAccount;
          const needsSourceToBudgetRate =
            !sameCurrency &&
            !!budgetCurrency &&
            source.ownAccount.Currency !== budgetCurrency &&
            choice.targetAccount.Currency !== budgetCurrency;
          const sourceToBudgetRate =
            needsSourceToBudgetRate && budgetCurrency
              ? await getExchangeRate(
                  outflowAccount.Currency,
                  budgetCurrency,
                  (source.flow.isOutflow ? freshTransaction : candidate).Date,
                  budgetId
                )
              : null;

          const transferArgs = buildConvertToTransferArgs({
            transaction: freshTransaction,
            category: source.categoryName,
            ownAccount: source.ownAccount,
            counterpart: choice.targetAccount,
            categories,
            transferId,
            importIdentities,
            budgetCurrency,
            sourceToBudgetRate,
            pairWith: {
              transaction: candidate,
              category: choice.candidateCategory,
              importIdentities: services.importHistory?.duplicates.identities(candidate.ID) ?? [],
            },
          });

          await runUndoGroup(t`Link transfer`, async () => {
            await executeSpaceMutation(runtime, {
              op: 'transactions.delete',
              payload: { id: freshTransaction.ID },
              meta: { label: 'convertToTransfer.delete' },
            });
            await executeSpaceMutation(runtime, {
              op: 'transactions.delete',
              payload: { id: candidate.ID },
              meta: { label: 'convertToTransfer.deletePair' },
            });
            await executeSpaceMutation(runtime, {
              op: 'transactions.addTransfer',
              payload: { ...transferArgs },
              meta: { label: 'convertToTransfer.addTransfer' },
            });
          });
          toast.success(
            t`Linked transfer with the existing transaction in ${choice.targetAccount.Name}`
          );
          onSuccess?.();
          return true;
        }

        const transferArgs = buildConvertToTransferArgs({
          transaction: freshTransaction,
          category: source.categoryName,
          ownAccount: source.ownAccount,
          counterpart: choice.targetAccount,
          categories,
          transferId,
          counterpartAmount: choice.counterpartAmount,
          importIdentities,
        });

        await runUndoGroup(t`Convert to transfer`, async () => {
          await executeSpaceMutation(runtime, {
            op: 'transactions.delete',
            payload: { id: freshTransaction.ID },
            meta: { label: 'convertToTransfer.delete' },
          });
          await executeSpaceMutation(runtime, {
            op: 'transactions.addTransfer',
            payload: { ...transferArgs },
            meta: { label: 'convertToTransfer.addTransfer' },
          });
        });
        toast.success(t`Converted to a transfer with ${choice.targetAccount.Name}`);
        onSuccess?.();
        return true;
      } catch (error) {
        toast.error(t`Couldn't convert to a transfer`, {
          description: error instanceof Error ? error.message : undefined,
        });
        return false;
      } finally {
        setIsSubmitting(false);
      }
    },
    [blockerMessage, budgetCurrency, budgetId, categories, runtime, session, t]
  );

  const requestUnlink = React.useCallback(
    async (transactionId: number) => {
      const row = rows.find((candidate) => candidate.ID === transactionId);
      if (!row || !isLinkedTransferRow(row) || isPending) return;

      setIsPending(true);
      try {
        const services = runtime.services();
        const survivor = (await services.transactions.getTransactionByID(
          transactionId
        )) as ConvertibleTransaction;
        const legs = (
          survivor.TransferID
            ? await services.transactions.getTransactionsByTransferID(survivor.TransferID)
            : [survivor]
        ) as ConvertibleTransaction[];
        const links = await services.transactions.getTransactionLinks(transactionId);
        const blocker = getRevertBlocker({ legs, transactionId, links });
        if (blocker) {
          toast.error(t`Couldn't convert the transfer`, { description: blockerMessage(blocker) });
          return;
        }

        const partner = legs.find((leg) => leg.ID !== transactionId);
        const ownAccount = accounts.find((account) => account.ID === survivor.AccountID);
        const partnerAccount = accounts.find((account) => account.ID === partner?.AccountID);
        if (!partner || !ownAccount || !partnerAccount || !survivor.TransferID) return;

        const transfersCategoryId = categories.find((c) => c.Name === 'Transfers')?.ID ?? 0;
        const addArgs = buildRevertToTransactionArgs({
          survivor,
          ownAccount,
          partnerAccount,
          transfersCategoryId,
          importIdentities: services.importHistory?.duplicates.identities(transactionId) ?? [],
        });
        const partnerArgs = buildRevertToTransactionArgs({
          survivor: partner,
          ownAccount: partnerAccount,
          partnerAccount: ownAccount,
          transfersCategoryId,
          importIdentities: services.importHistory?.duplicates.identities(partner.ID) ?? [],
        });

        await runUndoGroup(t`Convert transfer to transaction`, async () => {
          await executeSpaceMutation(runtime, {
            op: 'transactions.deleteTransfer',
            payload: { transferId: survivor.TransferID },
            meta: { label: 'unlinkTransfer.deleteTransfer' },
          });
          await executeSpaceMutation(runtime, {
            op: 'transactions.add',
            payload: { ...addArgs },
            meta: { label: 'unlinkTransfer.add' },
          });
          await executeSpaceMutation(runtime, {
            op: 'transactions.add',
            payload: { ...partnerArgs },
            meta: { label: 'unlinkTransfer.addPartner' },
          });
        });
        const otherAccount = partnerAccount.Name;
        toast.success(t`Both sides are regular transactions now`, {
          description: t`Nothing was deleted. The other side stays in ${otherAccount}.`,
        });
      } catch (error) {
        toast.error(t`Couldn't convert the transfer`, {
          description: error instanceof Error ? error.message : undefined,
        });
      } finally {
        setIsPending(false);
      }
    },
    [accounts, blockerMessage, categories, isPending, rows, runtime, t]
  );

  const dialog = (
    <ConvertToTransferDialog
      open={session !== null}
      onOpenChange={(open) => {
        if (!open && !isSubmitting) setSession(null);
      }}
      source={session?.source ?? null}
      accounts={accounts}
      initialTargetAccountId={session?.initialTargetAccountId ?? null}
      initialCandidate={session?.initialCandidate ?? null}
      loadTargetData={loadTargetData}
      onConfirm={handleConfirm}
      isSubmitting={isSubmitting}
    />
  );

  return {
    requestConversion,
    requestLinkPair,
    requestUnlink,
    dialog,
    isPending: isPending || isSubmitting,
  };
}
