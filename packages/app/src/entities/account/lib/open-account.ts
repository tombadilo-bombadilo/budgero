interface OpenableAccount {
  ID: number;
  Archived?: boolean | null;
}

/**
 * The account whose register is open (`/accounts/:id`), for adding a
 * transaction to it from anywhere. Undefined on other pages, and for an
 * archived account or one of another budget.
 */
export function openAccountId(
  pathname: string,
  accounts: readonly OpenableAccount[]
): number | undefined {
  const match = /^\/accounts\/(\d+)\/?$/.exec(pathname);
  if (!match) return undefined;
  const id = Number(match[1]);
  return accounts.find((account) => account.ID === id && !account.Archived)?.ID;
}
