import { useCallback } from 'react';
import { useUpdateTransactionColumn } from '@entities/transaction/api/mutations';
import { useRuntime } from '@shared/runtime/runtime-provider';
import { refreshTransferAmountsMemo } from '@features/transactions/lib/transfer-amounts-memo';

interface Leg {
  transactionId: number;
  accountId: number;
}

interface LegRow {
  Memo?: string | null;
  InflowNative?: number | null;
  OutflowNative?: number | null;
  InflowConverted?: number | null;
  OutflowConverted?: number | null;
}

/**
 * After a transfer's amounts or rate change, rewrites the "(25.00 USD →
 * 10.00 EUR)" note at the end of both memos to the amounts now stored. Run it
 * inside the same undo group as the change, so one undo restores both.
 */
export function useRefreshTransferMemos() {
  const runtime = useRuntime();
  const updateColumn = useUpdateTransactionColumn();

  return useCallback(
    async (
      source: Leg & { currency: string },
      destination: Leg & { currency: string }
    ): Promise<void> => {
      const services = runtime.services();
      const [sent, received] = (await Promise.all([
        services.transactions.getTransactionByID(source.transactionId),
        services.transactions.getTransactionByID(destination.transactionId),
      ])) as LegRow[];
      if (!sent || !received) return;
      const sentAmount = sent.OutflowNative ?? sent.OutflowConverted ?? 0;
      const receivedAmount = received.InflowNative ?? received.InflowConverted ?? 0;
      for (const [leg, row] of [
        [source, sent],
        [destination, received],
      ] as const) {
        const memo = refreshTransferAmountsMemo(
          row.Memo,
          sentAmount,
          source.currency,
          receivedAmount,
          destination.currency
        );
        if (memo === null) continue;
        await updateColumn.mutateAsync({
          transactionId: leg.transactionId,
          column: 'Memo',
          value: memo,
          accountId: leg.accountId,
        });
      }
    },
    [runtime, updateColumn]
  );
}
