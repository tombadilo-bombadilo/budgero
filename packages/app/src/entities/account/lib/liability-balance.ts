/**
 * A card or loan balance is what you owe while it is negative. Above zero you
 * have paid too much, and the bank owes you: an asset, as in the reports.
 */
export function splitLiabilityBalance(balance: number): { owed: number; credit: number } {
  return { owed: Math.max(0, -balance), credit: Math.max(0, balance) };
}

/** Totals of several card or loan balances; one card's credit never hides another's debt. */
export function sumLiabilityBalances(balances: readonly number[]): {
  owed: number;
  credit: number;
} {
  const total = { owed: 0, credit: 0 };
  for (const balance of balances) {
    const { owed, credit } = splitLiabilityBalance(balance);
    total.owed += owed;
    total.credit += credit;
  }
  return total;
}

/**
 * A card or loan balance for display: the amount owed without a sign, money in
 * your favour with a plus. An amount that rounds to zero gets no plus.
 */
export function formatLiabilityBalance(balance: number, format: (value: number) => string): string {
  const amount = format(Math.abs(balance));
  return balance > 0 && amount !== format(0) ? `+${amount}` : amount;
}
