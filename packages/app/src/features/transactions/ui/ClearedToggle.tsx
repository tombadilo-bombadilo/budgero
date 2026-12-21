import { useLingui } from '@lingui/react/macro';
import { CircleCheck, CircleDashed } from 'lucide-react';
import { toast } from 'sonner';
import { useSetTransactionsCleared } from '@entities/transaction/api/useTransactions';
import { cn } from '@shared/lib/utils';

interface ClearedButtonProps {
  cleared: boolean;
  onToggle: (cleared: boolean) => void;
  disabled?: boolean;
  /** Trigger size, e.g. 'h-7 w-7' (desktop table) or 'h-6 w-6' (mobile card). */
  size?: string;
  /** Icon size, e.g. 'h-4 w-4' or 'h-3.5 w-3.5'. */
  iconSize?: string;
}

/** Round icon button for the cleared state, also of a transaction that isn't saved yet. */
export function ClearedButton({
  cleared,
  onToggle,
  disabled,
  size = 'h-7 w-7',
  iconSize = 'h-4 w-4',
}: ClearedButtonProps) {
  const { t } = useLingui();

  return (
    <button
      type="button"
      aria-pressed={cleared}
      aria-label={cleared ? t`Cleared — mark as uncleared` : t`Uncleared — mark as cleared`}
      title={cleared ? t`Cleared` : t`Uncleared`}
      disabled={disabled}
      onClick={(event) => {
        event.stopPropagation();
        onToggle(!cleared);
      }}
      className={cn(
        size,
        'inline-flex shrink-0 items-center justify-center rounded-full transition-colors',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60',
        cleared
          ? 'text-success hover:bg-success/10'
          : 'text-muted-foreground/60 hover:bg-muted hover:text-success'
      )}
    >
      {cleared ? <CircleCheck className={iconSize} /> : <CircleDashed className={iconSize} />}
    </button>
  );
}

interface ClearedToggleProps extends Pick<ClearedButtonProps, 'cleared' | 'size' | 'iconSize'> {
  transactionId: number;
}

/**
 * Toggles a saved transaction between uncleared and cleared. Reconciled
 * transactions are locked and use StatusIndicatorPopover instead.
 */
export function ClearedToggle({ transactionId, ...button }: ClearedToggleProps) {
  const { t } = useLingui();
  const setCleared = useSetTransactionsCleared();

  return (
    <ClearedButton
      {...button}
      disabled={setCleared.isPending}
      onToggle={(cleared) =>
        setCleared.mutate(
          { ids: [transactionId], cleared },
          { onError: () => toast.error(t`Could not update cleared status`) }
        )
      }
    />
  );
}
