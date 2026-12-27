import { isDebtAccountType, linkedCategoryOf } from '@budgero/core/browser';
import { needsReceivedAmount, type SplitTransferAccount } from './split-transfer';

/** A split line as the loan rules read it; each editor maps its own shape to this. */
export interface LoanLine {
  transferAccountId?: number | null;
  inflow: number;
  outflow: number;
  receivedAmount?: number | null;
}

/** The loan rules' view of a line of an existing transaction's split. */
export const loanLineOf = (line: {
  transfer_account_id?: number | null;
  inflow: number;
  outflow: number;
  received_amount?: number | null;
}): LoanLine => ({
  transferAccountId: line.transfer_account_id,
  inflow: Number(line.inflow) || 0,
  outflow: Number(line.outflow) || 0,
  receivedAmount: line.received_amount,
});

const onBudget = (account: SplitTransferAccount) =>
  account.OnBudget == null || Number(account.OnBudget) !== 0;

/**
 * Per line, the on-budget loan or mortgage whose linked category the line is
 * spent in, or undefined. Previews what the core sets on save
 * (SplitService.applyLoanLines): only money leaving an on-budget account that
 * is no loan itself, and only while there is debt left; lines to one loan use
 * the debt up in order. `saved` are the transaction's stored lines, whose
 * payments the loan's balance already includes.
 */
export function loansPaidByLines(
  lines: readonly LoanLine[],
  parent: SplitTransferAccount | undefined,
  accounts: readonly SplitTransferAccount[],
  saved: readonly LoanLine[] = []
): (SplitTransferAccount | undefined)[] {
  if (!parent || !onBudget(parent) || isDebtAccountType(parent.Type)) {
    return lines.map(() => undefined);
  }
  const paid = (line: LoanLine, loan: SplitTransferAccount) =>
    needsReceivedAmount(parent.Currency, loan)
      ? Math.abs(Number(line.receivedAmount) || 0)
      : line.outflow;
  const owed = new Map<number, number>();
  const debtOf = (loan: SplitTransferAccount) =>
    owed.get(loan.ID) ??
    saved
      .filter((line) => line.transferAccountId === loan.ID)
      .reduce(
        // A stored line's received amount is what the loan's row holds.
        (debt, line) => debt + (line.inflow > 0 ? -1 : 1) * (line.receivedAmount ?? line.outflow),
        -Number(loan.BalanceNative ?? 0)
      );
  return lines.map((line) => {
    const loan = line.transferAccountId
      ? accounts.find((account) => account.ID === line.transferAccountId)
      : undefined;
    if (!loan || !onBudget(loan) || !isDebtAccountType(loan.Type) || line.inflow > 0) {
      return undefined;
    }
    const debt = debtOf(loan);
    owed.set(loan.ID, Math.max(0, debt - paid(line, loan)));
    return debt > 0 ? loan : undefined;
  });
}

/** The category a loan's payments are spent in; the core creates a missing one with the loan's name. */
export function loanCategoryName(
  loan: SplitTransferAccount,
  categories: readonly { ID: number; Name: string }[]
): string {
  const linked = linkedCategoryOf(loan.Metadata);
  return categories.find((category) => category.ID === linked)?.Name ?? loan.Name;
}
