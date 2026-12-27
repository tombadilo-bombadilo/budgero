import type { Account } from '@budgero/core/browser';

/** `accounts` in the order of `ids`; accounts not listed follow in their own order. */
export function applyAccountOrder<T extends Pick<Account, 'ID'>>(
  accounts: readonly T[],
  ids: readonly number[] | null
): T[] {
  if (!ids) return [...accounts];
  const position = new Map(ids.map((id, index) => [id, index]));
  return [...accounts].sort(
    (a, b) => (position.get(a.ID) ?? ids.length) - (position.get(b.ID) ?? ids.length)
  );
}
