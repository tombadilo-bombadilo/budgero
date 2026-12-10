import { t } from '@lingui/core/macro';
import { toast } from 'sonner';
import type { RecurringTransactionEditorSubmit } from '@features/recurring/ui/RecurringTransactionEditor';

type ValidRecurringSubmit = RecurringTransactionEditorSubmit & { accountId: number };

/**
 * Checks the editor's values before a recurring template is saved (settings
 * list, "make recurring" from a transaction). Shows a toast for the first
 * missing field and returns false.
 */
export function validateRecurringSubmit(
  values: RecurringTransactionEditorSubmit
): values is ValidRecurringSubmit {
  if (!values.accountId) {
    toast.error(t`Select an account`);
    return false;
  }
  if (values.toAccountId != null) {
    if (values.toAccountId === values.accountId) {
      toast.error(t`Pick two different accounts for a transfer`);
      return false;
    }
  } else if (!values.categoryId && !values.splits?.length) {
    toast.error(t`Select a category`);
    return false;
  }
  if (!values.amount || Number.isNaN(values.amount)) {
    toast.error(t`Enter a valid amount`);
    return false;
  }
  return true;
}

/** The template fields a create or update stores. */
export function recurringTemplateFields(values: ValidRecurringSubmit) {
  return {
    accountId: values.accountId,
    toAccountId: values.toAccountId,
    categoryId: values.categoryId,
    splits: values.splits,
    name: values.name,
    memo: values.memo,
    amount: values.amount,
    direction: values.direction,
    schedule: values.schedule,
    notifyDaysBefore: values.notifyDaysBefore,
    active: values.active,
  };
}

export function toastRecurringCreated() {
  toast.success(t`Recurring transaction created`, {
    description: t`We will remind you when it is almost due.`,
  });
}
