import * as React from 'react';
import { convertScaled, type Account } from '@budgero/core/browser';
import { getExchangeRate } from '@entities/currency/lib/currency-utils';
import { useUiStore } from '@shared/store/useUiStore';
import type { EditedSplitLine } from '@features/transactions/lib/split-edit';
import {
  needsReceivedAmount,
  type SplitTransferAccount,
} from '@features/transactions/lib/split-transfer';

/** How the hook reads a split editor's line (each editor keeps its own shape). */
export interface ReceivedLineAccess<L> {
  target: (line: L) => number | null | undefined;
  /** The line's amount (magnitude) in the editor's currency. */
  amount: (line: L) => number;
  received: (line: L) => number | null | undefined;
  /** false once the user typed an amount (or it was entered before). */
  auto: (line: L) => boolean;
  /** The line amount the stored received amount belongs to (lines loaded from a save). */
  base?: (line: L) => number | null | undefined;
}

interface Options<L> {
  lines: readonly L[] | null;
  access: ReceivedLineAccess<L>;
  /** Called with the auto lines whose estimate changed (line index → amount, null = none). */
  onEstimates: (estimates: ReadonlyMap<number, number | null>) => void;
  accounts: readonly SplitTransferAccount[];
  /** The parent account's currency (decides which lines ask). */
  parentCurrency: string | null | undefined;
  /** Currency of the line amounts the editor shows. */
  amountCurrency: string | null | undefined;
  date: string;
  budgetId: number;
}

/**
 * Prefills the "Received in" amount of a split editor's transfer lines to an
 * account in another currency: the line amount at the exchange rate of the
 * parent's date, until the user types one. A line loaded with its stored
 * amount keeps it while its own amount is unchanged.
 */
export function useAutoReceivedAmounts<L>({
  lines,
  access,
  onEstimates,
  accounts,
  parentCurrency,
  amountCurrency,
  date,
  budgetId,
}: Options<L>): void {
  const [rates, setRates] = React.useState<Record<string, number | null>>({});

  const targetOf = (line: L) => {
    const id = access.target(line);
    const account = id ? accounts.find((candidate) => candidate.ID === Number(id)) : undefined;
    return account && needsReceivedAmount(parentCurrency, account) ? account : undefined;
  };
  const rateKey = (currency: string) => `${amountCurrency}:${currency}:${date}`;

  // The rates the auto lines need (one key per target currency).
  const wanted = new Set<string>();
  for (const line of lines ?? []) {
    const target = targetOf(line);
    if (amountCurrency && target?.Currency && access.auto(line))
      wanted.add(rateKey(target.Currency));
  }
  const wantedKey = [...wanted].sort().join('|');

  React.useEffect(() => {
    const missing = wantedKey ? wantedKey.split('|').filter((key) => !(key in rates)) : [];
    if (!missing.length || !budgetId) return;
    let cancelled = false;
    void Promise.all(
      missing.map(async (key) => {
        const [from, to, day] = key.split(':');
        try {
          return [key, await getExchangeRate(from, to, day, budgetId)] as const;
        } catch {
          return [key, null] as const;
        }
      })
    ).then((entries) => {
      if (!cancelled) setRates((previous) => ({ ...previous, ...Object.fromEntries(entries) }));
    });
    return () => {
      cancelled = true;
    };
  }, [wantedKey, rates, budgetId]);

  // Auto lines whose estimate differs from what they hold (none once in
  // step). Without a rate (yet) an auto-filled amount is cleared rather than
  // left stale: the editor then asks for one.
  const estimates = new Map<number, number | null>();
  (lines ?? []).forEach((line, index) => {
    const target = targetOf(line);
    if (!amountCurrency || !target?.Currency || !access.auto(line)) return;
    const amount = access.amount(line);
    const stored = access.received(line) ?? null;
    if (stored && amount && access.base?.(line) === amount) return;
    const rate = rates[rateKey(target.Currency)];
    const estimate =
      amount && rate ? convertScaled(amount, rate, amountCurrency, target.Currency) : null;
    const next = estimate && estimate > 0 ? estimate : null;
    if (next !== stored) estimates.set(index, next);
  });
  const estimatesKey = [...estimates].map(([index, value]) => `${index}=${value ?? ''}`).join(',');

  // Each set of estimates is applied once; once the lines hold them the key
  // is empty again, so the same estimate later (a line retargeted and back,
  // removed and re-added, a fresh form) applies again.
  const applied = React.useRef('');
  React.useEffect(() => {
    if (!estimatesKey) {
      applied.current = '';
      return;
    }
    if (applied.current === estimatesKey) return;
    applied.current = estimatesKey;
    onEstimates(
      new Map(
        estimatesKey.split(',').map((entry) => {
          const [index, value] = entry.split('=');
          return [Number(index), value ? Number(value) : null] as [number, number | null];
        })
      )
    );
  }, [estimatesKey, onEstimates]);
}

const EDITED_SPLIT_LINE_ACCESS: ReceivedLineAccess<EditedSplitLine> = {
  target: (line) => line.transfer_account_id,
  amount: (line) => Number(line.inflow) || Number(line.outflow) || 0,
  received: (line) => line.received_amount,
  auto: (line) => line.received_auto !== false,
  base: (line) => line.received_base,
};

/**
 * useAutoReceivedAmounts for the editors of an existing transaction's splits
 * (split dialog, mobile card): writes the estimates into their lines.
 */
export function useAutoReceivedSplitAmounts<L extends EditedSplitLine>({
  lines,
  setLines,
  accounts,
  ownAccount,
  amountCurrency,
  date,
  budgetId,
}: {
  lines: L[] | null;
  setLines: React.Dispatch<React.SetStateAction<L[] | null>>;
  accounts: readonly Account[];
  ownAccount: Account | undefined;
  amountCurrency: 'converted' | 'native';
  date: string;
  budgetId: number;
}): void {
  const budgetCurrency = useUiStore((state) => state.selectedBudget?.DisplayCurrency);
  useAutoReceivedAmounts<L>({
    lines,
    access: EDITED_SPLIT_LINE_ACCESS,
    onEstimates: (estimates) =>
      setLines((prev) =>
        prev
          ? prev.map((line, i) =>
              estimates.has(i) ? { ...line, received_amount: estimates.get(i) } : line
            )
          : prev
      ),
    accounts,
    parentCurrency: ownAccount?.Currency,
    amountCurrency: amountCurrency === 'native' ? ownAccount?.Currency : budgetCurrency,
    date,
    budgetId,
  });
}
