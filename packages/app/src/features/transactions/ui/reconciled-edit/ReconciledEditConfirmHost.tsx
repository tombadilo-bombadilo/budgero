import { useLingui } from '@lingui/react/macro';
import { ConfirmDialog } from '@shared/ui/confirm-dialog';
import { useReconciledEditConfirmStore } from './reconciled-edit-confirm';
import type { GuardAccount, ReconciledChangeAction } from './reconcile-guard';

/** The one dialog behind confirmReconciledEdit; mounted once in the dashboard layout. */
export function ReconciledEditConfirmHost() {
  const { t } = useLingui();
  const pending = useReconciledEditConfirmStore((state) => state.pending);
  const settle = useReconciledEditConfirmStore((state) => state.settle);

  const history = pending?.kind === 'history' ? (pending.accounts ?? []) : null;

  const historyText = (accounts: GuardAccount[], action: ReconciledChangeAction | undefined) => {
    const confirmText =
      action === 'add' ? t`Add anyway` : action === 'delete' ? t`Delete anyway` : t`Save anyway`;
    if (accounts.length === 1) {
      const account = accounts[0];
      const name = account.Name;
      const reconciledAt = account.ReconciledAt
        ? new Date(account.ReconciledAt).toLocaleDateString()
        : null;
      return {
        title: t`Change the reconciled balance of ${name}?`,
        description: reconciledAt
          ? t`${name} was reconciled on ${reconciledAt}. This changes the balance you reconciled, so you'll need to reconcile ${name} again.`
          : t`This changes the reconciled balance of ${name}, so you'll need to reconcile it again.`,
        confirmText,
      };
    }
    const names = accounts.map((account) => account.Name).join(', ');
    return {
      title: t`Change reconciled balances?`,
      description: t`This changes the reconciled balance of ${names}, so you'll need to reconcile them again.`,
      confirmText,
    };
  };

  const text = history
    ? historyText(history, pending?.action)
    : {
        title: t`Change a reconciled transaction?`,
        description:
          pending?.kind === 'transfer'
            ? t`This transfer has a reconciled side. Saving marks each side whose amount changes as uncleared, so you'll need to reconcile that account again.`
            : t`This changes a transaction that is already reconciled. Saving marks it as uncleared, so you'll need to reconcile the account again.`,
        confirmText: t`Save and mark uncleared`,
      };

  return (
    <ConfirmDialog
      open={pending !== null}
      onOpenChange={(open) => {
        if (!open) settle(false);
      }}
      title={text.title}
      description={text.description}
      confirmText={text.confirmText}
      cancelText={t`Cancel`}
      variant={pending?.action === 'delete' ? 'destructive' : 'default'}
      onConfirm={() => settle(true)}
    />
  );
}
