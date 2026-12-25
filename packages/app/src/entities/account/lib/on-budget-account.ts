import { getAccountTypeDefinition } from '../model/accountTypes';

interface BudgetFlagAccount {
  Type: string;
  OnBudget?: boolean | number | null;
}

/**
 * Whether an account sits in the On Budget group. SQLite has no boolean type,
 * so a stored flag arrives as 0 or 1; the account type decides only when the
 * flag is missing.
 */
export function isOnBudgetAccount(account: BudgetFlagAccount): boolean {
  if (account.OnBudget !== undefined && account.OnBudget !== null) {
    return Boolean(account.OnBudget);
  }
  return getAccountTypeDefinition(account.Type)?.budgetType !== 'always-off';
}
