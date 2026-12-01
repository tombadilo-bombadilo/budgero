import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useEffect } from 'react';
import { CheckCircle2, AlertTriangle, XCircle, X, RefreshCw } from 'lucide-react';
import { cn } from '@shared/lib/utils';
import { Progress } from '@shared/ui/progress';
import { Button } from '@shared/ui/button';
import { useBankSyncProgressStore } from '../model/bank-sync-progress-store';

const AUTO_DISMISS_MS = 5_000;

/**
 * Shared banner for every bank sync entry point (Settings, account Sync,
 * Link and import, auto-sync). Driven by {@link useBankSyncProgressStore}.
 */
export function BankSyncStatusBanner() {
  const { t } = useLingui();
  const status = useBankSyncProgressStore((s) => s.status);
  const phase = useBankSyncProgressStore((s) => s.phase);
  const current = useBankSyncProgressStore((s) => s.current);
  const total = useBankSyncProgressStore((s) => s.total);
  const accountName = useBankSyncProgressStore((s) => s.accountName);
  const provider = useBankSyncProgressStore((s) => s.provider);
  const imported = useBankSyncProgressStore((s) => s.imported);
  const reviews = useBankSyncProgressStore((s) => s.reviews);
  const errors = useBankSyncProgressStore((s) => s.errors);
  const dismiss = useBankSyncProgressStore((s) => s.dismiss);

  useEffect(() => {
    if (status !== 'success' && status !== 'partial') return undefined;
    const timer = window.setTimeout(() => dismiss(), AUTO_DISMISS_MS);
    return () => window.clearTimeout(timer);
  }, [status, dismiss]);

  if (status === 'idle') return null;

  const percent = total > 0 ? Math.min(100, Math.round((current / total) * 100)) : 0;
  const running = status === 'running';
  const tone =
    status === 'success'
      ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-950 dark:text-emerald-50'
      : status === 'partial'
        ? 'border-amber-500/40 bg-amber-500/10 text-amber-950 dark:text-amber-50'
        : status === 'error'
          ? 'border-destructive/40 bg-destructive/10 text-destructive'
          : 'border-border bg-muted/60 text-foreground';

  let body: string;
  if (running) {
    if (phase === 'fetching') {
      body = provider ? t`Fetching transactions from ${provider}…` : t`Fetching bank transactions…`;
    } else if (phase === 'importing') {
      const where = accountName ? t`Importing ${accountName}…` : t`Importing bank transactions…`;
      body = total > 0 ? `${where} ${current}/${total}` : where;
    } else {
      body = t`Starting bank sync…`;
    }
  } else if (status === 'error') {
    const [firstError] = errors;
    body = firstError || t`Bank sync failed`;
  } else if (imported > 0) {
    body = plural(imported, {
      one: 'Imported # bank transaction',
      other: 'Imported # bank transactions',
    });
    if (reviews > 0) {
      body = `${body} · ${plural(reviews, {
        one: '# needs review',
        other: '# need review',
      })}`;
    }
    if (errors.length) body = `${body} · ${t`Some accounts had errors`}`;
  } else if (reviews > 0) {
    body = plural(reviews, {
      one: '# bank transaction needs review',
      other: '# bank transactions need review',
    });
  } else if (errors.length) {
    const [firstError] = errors;
    body = firstError;
  } else {
    body = t`Up to date`;
  }

  const Icon =
    status === 'success'
      ? CheckCircle2
      : status === 'partial'
        ? AlertTriangle
        : status === 'error'
          ? XCircle
          : RefreshCw;

  return (
    <div
      role="status"
      aria-live="polite"
      className={cn('border-b px-4 py-2 text-sm', tone)}
      data-testid="bank-sync-status-banner"
    >
      <div className="mx-auto flex max-w-5xl items-start gap-3">
        <Icon className={cn('mt-0.5 h-4 w-4 shrink-0', running && 'animate-spin')} aria-hidden />
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="font-medium leading-snug">{body}</div>
          {running && (
            <Progress
              value={total > 0 ? percent : undefined}
              className={cn('h-1.5', total === 0 && 'animate-pulse')}
            />
          )}
          {!running && errors.length > 1 && (
            <p className="text-xs opacity-80 whitespace-pre-wrap line-clamp-3">
              {errors.slice(0, 3).join('\n')}
            </p>
          )}
        </div>
        {!running && (
          <Button
            type="button"
            size="icon"
            variant="ghost"
            className="h-7 w-7 shrink-0"
            onClick={dismiss}
            aria-label={t`Dismiss`}
          >
            <X className="h-3.5 w-3.5" />
          </Button>
        )}
      </div>
      {running && total > 0 && (
        <span className="sr-only">
          <Trans>
            Bank sync progress {current} of {total}
          </Trans>
        </span>
      )}
    </div>
  );
}
