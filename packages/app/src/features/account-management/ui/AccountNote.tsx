import { Trans, useLingui } from '@lingui/react/macro';
import { useState } from 'react';
import { StickyNote } from 'lucide-react';
import { toast } from 'sonner';
import type { Account } from '@budgero/core/browser';
import { useEditAccount } from '@entities/account/api/useAccounts';
import { toastError } from '@shared/lib/errors';
import { cn } from '@shared/lib/utils';
import { Button } from '@shared/ui/button';
import { Textarea } from '@shared/ui/textarea';
import {
  ACCOUNT_NOTE_MAX_LENGTH,
  accountNoteFromMetadata,
  withAccountNote,
} from '../lib/edit-account-metadata';

/**
 * Free-text note on the account page (stored in the account's metadata, so it
 * syncs and undoes with the account). Empty: a small "Add note" button.
 * Render it with key={account.ID} so another account starts out of edit mode.
 */
export function AccountNote({
  account,
  budgetId,
  className,
}: {
  account: Account;
  budgetId: number;
  className?: string;
}) {
  const { t } = useLingui();
  const saved = accountNoteFromMetadata(account.Metadata);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const editAccount = useEditAccount();

  const startEditing = () => {
    setDraft(saved);
    setEditing(true);
  };

  const save = () => {
    const next = draft.trim();
    if (next === saved) {
      setEditing(false);
      return;
    }
    editAccount.mutate(
      {
        id: account.ID,
        name: account.Name,
        type: account.Type,
        currency: account.Currency,
        budget_id: budgetId,
        oldCurrency: account.Currency,
        metadata: withAccountNote(account.Metadata, next),
        onBudget: Boolean(account.OnBudget),
      },
      {
        onSuccess: () => {
          setEditing(false);
          toast.success(next ? t`Note saved` : t`Note removed`);
        },
        onError: (error) => toastError(t`Could not save the note`, error, t`Please try again.`),
      }
    );
  };

  const cancel = () => {
    setDraft(saved);
    setEditing(false);
  };

  if (editing) {
    return (
      <div className={cn('space-y-2', className)} data-testid="account-note-editor">
        <Textarea
          autoFocus
          value={draft}
          maxLength={ACCOUNT_NOTE_MAX_LENGTH}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              cancel();
            } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              save();
            }
          }}
          placeholder={t`For example: account number, what this account is for, who uses it`}
          aria-label={t`Account note`}
          className="min-h-20 bg-card"
        />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={cancel}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="button" size="sm" onClick={save} disabled={editAccount.isPending}>
            <Trans>Save note</Trans>
          </Button>
        </div>
      </div>
    );
  }

  if (!saved) {
    return (
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={startEditing}
        className={cn('h-8 gap-1.5 px-2 text-muted-foreground', className)}
        data-testid="account-note-add"
      >
        <StickyNote className="size-4" />
        <Trans>Add note</Trans>
      </Button>
    );
  }

  return (
    <button
      type="button"
      onClick={startEditing}
      aria-label={t`Edit account note`}
      data-testid="account-note"
      className={cn(
        'flex w-full items-start gap-2 rounded-xl border border-border/60 bg-card px-3 py-2.5 text-left text-sm transition-colors hover:bg-accent/40',
        className
      )}
    >
      <StickyNote className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">{saved}</span>
    </button>
  );
}
