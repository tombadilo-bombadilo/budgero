import * as React from 'react';
import { useLingui } from '@lingui/react/macro';
import type { ConversionBlocker } from '@features/transactions/lib/transfer-conversion';

/** Explains why a transaction can't be converted to (or back from) a transfer. */
export function useConversionBlockerMessage(): (blocker: ConversionBlocker) => string {
  const { t } = useLingui();
  return React.useCallback(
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
}
