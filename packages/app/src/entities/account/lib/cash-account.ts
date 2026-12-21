import { AccountTypeEnum } from '@budgero/core/browser';

/** A Cash account has no bank behind it: its transactions start cleared. */
export const isCashAccount = (account: { Type?: string | null } | null | undefined): boolean =>
  account?.Type?.toLowerCase() === AccountTypeEnum.CASH.toLowerCase();
