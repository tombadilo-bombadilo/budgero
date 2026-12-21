import * as React from 'react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { ArrowLeftRight, Info, Link2, MinusCircle, Plus } from 'lucide-react';
import type { Account } from '@budgero/core/browser';
import { formatNativeAmount } from '@entities/currency/lib/currency-utils';
import { getErrorMessage } from '@shared/lib/errors';
import { cn } from '@shared/lib/utils';
import { Button } from '@shared/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@shared/ui/dialog';
import { Label } from '@shared/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@shared/ui/select';
import { Spinner } from '@shared/ui/spinner';
import { Switch } from '@shared/ui/switch';
import { useConversionBlockerMessage } from '@features/transactions/api/useConversionBlockerMessage';
import {
  summarizeBulkTransfer,
  withoutCreates,
  type BulkRowResult,
  type BulkSkipReason,
  type BulkTransferPlan,
  type BulkTransferRow,
} from '@features/transactions/lib/bulk-transfer';
import { formatShortDate } from '@features/transactions/lib/short-date';

interface BulkTransferDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  ownAccount: Account | null;
  selectedCount: number;
  accounts: Account[];
  /** Works out what would happen to every row; null while the data is not ready. */
  loadPlan: (targetAccount: Account) => Promise<BulkTransferPlan | null>;
  /** False when nothing was saved: the preview is loaded again. */
  onConfirm: (plan: BulkTransferPlan) => Promise<boolean>;
  /** Set while the conversion runs. */
  progress: { done: number; total: number } | null;
}

type ResultKind = BulkRowResult['kind'];

const RESULT_ICONS = { link: Link2, create: Plus, skip: MinusCircle } as const;

export function BulkTransferDialog({
  open,
  onOpenChange,
  ownAccount,
  selectedCount,
  accounts,
  loadPlan,
  onConfirm,
  progress,
}: BulkTransferDialogProps) {
  const { t } = useLingui();
  const [targetAccountId, setTargetAccountId] = React.useState<number | null>(null);
  const [allowCreate, setAllowCreate] = React.useState(true);
  const [filter, setFilter] = React.useState<ResultKind | null>(null);
  const [plan, setPlan] = React.useState<BulkTransferPlan | null>(null);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [reloadKey, setReloadKey] = React.useState(0);
  const isSubmitting = progress !== null;

  const targetAccounts = React.useMemo(() => {
    const others = accounts.filter((account) => !account.Archived && account.ID !== ownAccount?.ID);
    return [
      ...others.filter((account) => Boolean(account.OnBudget)),
      ...others.filter((account) => !account.OnBudget),
    ];
  }, [accounts, ownAccount?.ID]);

  React.useEffect(() => {
    if (open) return;
    setTargetAccountId(null);
    setAllowCreate(true);
    setFilter(null);
  }, [open]);

  // Read when the preview loads, not a reason to load it again: a background refresh of
  // the account list must not restart the preview the user is reading.
  const targetAccountsRef = React.useRef(targetAccounts);
  React.useEffect(() => {
    targetAccountsRef.current = targetAccounts;
  }, [targetAccounts]);

  React.useEffect(() => {
    setPlan(null);
    setLoadError(null);
    setFilter(null);
    const target = targetAccountsRef.current.find((account) => account.ID === targetAccountId);
    if (!open || !target) return;
    let stale = false;
    loadPlan(target).then(
      (next) => {
        if (!stale) setPlan(next);
      },
      (error: unknown) => {
        if (!stale) setLoadError(getErrorMessage(error));
      }
    );
    return () => {
      stale = true;
    };
  }, [open, targetAccountId, loadPlan, reloadKey]);

  const shownPlan = React.useMemo(
    () => (plan && !allowCreate ? withoutCreates(plan) : plan),
    [allowCreate, plan]
  );
  const totals = React.useMemo(
    () => (shownPlan ? summarizeBulkTransfer(shownPlan) : null),
    [shownPlan]
  );
  const visibleRows = React.useMemo(
    () => shownPlan?.rows.filter((row) => !filter || row.result.kind === filter) ?? [],
    [filter, shownPlan]
  );
  const targetAccount = shownPlan?.targetAccount ?? null;
  const convertCount = totals ? totals.link + totals.create : 0;

  const handleConfirm = async () => {
    if (!shownPlan || convertCount === 0 || isSubmitting) return;
    if (await onConfirm(shownPlan)) onOpenChange(false);
    else setReloadKey((key) => key + 1);
  };

  const totalTiles: { kind: ResultKind; label: string }[] = [
    { kind: 'link', label: t`Link` },
    { kind: 'create', label: t`Add` },
    { kind: 'skip', label: t`Skip` },
  ];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex flex-col p-4 pb-0 sm:max-w-xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ArrowLeftRight className="h-4 w-4 text-primary" />
            <Trans>Convert to transfers</Trans>
          </DialogTitle>
          <DialogDescription>
            {plural(selectedCount, {
              one: `# transaction selected in ${ownAccount?.Name ?? ''}. Pick the other account to see what happens to it.`,
              other: `# transactions selected in ${ownAccount?.Name ?? ''}. Pick the other account to see what happens to each one.`,
            })}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-1.5">
          <Label htmlFor="bulk-transfer-account">
            <Trans>Other account</Trans>
          </Label>
          <Select
            value={targetAccountId !== null ? String(targetAccountId) : ''}
            onValueChange={(value) => setTargetAccountId(Number(value))}
            disabled={isSubmitting}
          >
            <SelectTrigger id="bulk-transfer-account" className="w-full">
              <SelectValue placeholder={t`Select account`} />
            </SelectTrigger>
            <SelectContent>
              {targetAccounts.map((account) => (
                <SelectItem key={account.ID} value={String(account.ID)}>
                  <span className="flex items-center gap-2">
                    <span>{account.Name}</span>
                    {account.Currency !== ownAccount?.Currency && (
                      <span className="text-xs text-muted-foreground">({account.Currency})</span>
                    )}
                    {!account.OnBudget && (
                      <span className="text-xs text-muted-foreground">
                        · <Trans>Off budget</Trans>
                      </span>
                    )}
                  </span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {targetAccountId !== null && !shownPlan && (
          <div className="flex min-h-24 items-center justify-center text-sm text-muted-foreground">
            {loadError !== null ? (
              <p role="alert" className="text-center text-destructive">
                <Trans>Couldn&apos;t load the preview.</Trans> {loadError}
              </p>
            ) : (
              <span className="flex items-center gap-2" role="status">
                <Spinner size="sm" />
                <Trans>Looking for matching transactions…</Trans>
              </span>
            )}
          </div>
        )}

        {shownPlan && totals && targetAccount && (
          <>
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 space-y-0.5">
                <Label htmlFor="bulk-transfer-create">
                  <Trans>Add missing transactions</Trans>
                </Label>
                <p id="bulk-transfer-create-hint" className="text-xs text-muted-foreground">
                  <Trans>
                    When {targetAccount.Name} has no matching transaction, Budgero adds the other
                    side as uncleared. Switch it off to only link existing transactions.
                  </Trans>
                </p>
              </div>
              <Switch
                id="bulk-transfer-create"
                aria-describedby="bulk-transfer-create-hint"
                className="mt-0.5"
                checked={allowCreate}
                onCheckedChange={(checked) => {
                  setAllowCreate(checked);
                  setFilter(null);
                }}
                disabled={isSubmitting}
              />
            </div>

            <div className="grid grid-cols-3 gap-2">
              {totalTiles.map(({ kind, label }) => {
                const Icon = RESULT_ICONS[kind];
                return (
                  <button
                    key={kind}
                    type="button"
                    aria-pressed={filter === kind}
                    disabled={totals[kind] === 0}
                    onClick={() => setFilter((current) => (current === kind ? null : kind))}
                    className={cn(
                      'min-h-11 rounded-md border px-2 py-1.5 text-left transition-colors disabled:opacity-60',
                      filter === kind ? 'border-primary bg-primary/10' : 'hover:bg-muted/50'
                    )}
                  >
                    <span className="flex items-center gap-1 text-xs text-muted-foreground">
                      <Icon className="h-3 w-3 shrink-0" />
                      <span className="truncate">{label}</span>
                    </span>
                    <span className="block text-base font-semibold tabular-nums">
                      {totals[kind]}
                    </span>
                  </button>
                );
              })}
            </div>

            <dl className="space-y-1 rounded-md border bg-muted/25 p-3 text-xs">
              <BalanceLine account={shownPlan.ownAccount} change={0} />
              <BalanceLine account={targetAccount} change={totals.targetChange} />
            </dl>

            {totals.replacedCategories > 0 && (
              <div className="flex items-start gap-2 rounded-md border border-border/70 bg-muted/30 p-2.5 text-xs text-muted-foreground">
                <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
                <p>
                  {plural(totals.replacedCategories, {
                    one: 'The category of # transfer is replaced with Transfers, so it no longer counts as spending or income.',
                    other:
                      'The categories of # transfers are replaced with Transfers, so they no longer count as spending or income.',
                  })}
                </p>
              </div>
            )}

            <PlanRows
              rows={visibleRows}
              ownAccount={shownPlan.ownAccount}
              targetAccount={targetAccount}
            />
          </>
        )}

        {/* Stays in view while the list scrolls under it. */}
        <DialogFooter className="sticky bottom-0 z-10 -mx-4 mt-auto border-t bg-background px-4 py-3">
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={isSubmitting}
          >
            <Trans>Cancel</Trans>
          </Button>
          <Button
            type="button"
            onClick={() => void handleConfirm()}
            disabled={convertCount === 0 || isSubmitting}
          >
            {progress ? (
              <>
                <Spinner size="sm" />
                {progress.total > 0 ? (
                  <Trans>
                    Converting {progress.done} of {progress.total}…
                  </Trans>
                ) : (
                  <Trans>Converting…</Trans>
                )}
              </>
            ) : convertCount === 0 ? (
              <Trans>Convert to transfers</Trans>
            ) : (
              plural(convertCount, {
                one: 'Convert # transaction',
                other: 'Convert # transactions',
              })
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function BalanceLine({ account, change }: { account: Account; change: number }) {
  const { Currency: currency } = account;
  const balance = Number(account.BalanceNative ?? 0);
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="min-w-0 truncate text-muted-foreground">
        <Trans>Balance of {account.Name}</Trans>
      </dt>
      <dd className="shrink-0 font-mono tabular-nums">
        {change === 0 ? (
          <>
            {formatNativeAmount(balance, currency)} {currency}{' '}
            <span className="font-sans text-muted-foreground">
              (<Trans>no change</Trans>)
            </span>
          </>
        ) : (
          <>
            {formatNativeAmount(balance, currency)} →{' '}
            <span className="font-semibold">
              {formatNativeAmount(balance + change, currency)} {currency}
            </span>
          </>
        )}
      </dd>
    </div>
  );
}

function useSkipMessage(targetName: string): (reason: BulkSkipReason) => string {
  const { t } = useLingui();
  const blockerMessage = useConversionBlockerMessage();
  return (reason) => {
    switch (reason) {
      case 'projected':
        return t`This scheduled transaction is not posted yet.`;
      case 'gone':
        return t`This transaction was deleted or moved to another account.`;
      case 'several-matches':
        return t`More than one possible match in ${targetName}. Convert it on its own to pick one.`;
      case 'shared-match':
        return t`Another selected transaction has the same match in ${targetName}. Convert it on its own to pick one.`;
      case 'locked-match':
        return t`${targetName} already has a matching transaction that can't be linked, for example because it is reconciled.`;
      case 'no-match':
        return t`No matching transaction in ${targetName}.`;
      case 'no-rate':
        return t`No exchange rate for this date. Add a manual rate first.`;
      default:
        return blockerMessage(reason);
    }
  };
}

/** Memoized: progress updates must not render hundreds of rows again. */
const PlanRows = React.memo(function PlanRows({
  rows,
  ownAccount,
  targetAccount,
}: {
  rows: BulkTransferRow[];
  ownAccount: Account;
  targetAccount: Account;
}) {
  const { t } = useLingui();
  const skipMessage = useSkipMessage(targetAccount.Name);
  const targetAmount = (amount: number, isOutflow: boolean) =>
    `${isOutflow ? '+' : '-'}${formatNativeAmount(amount, targetAccount.Currency)} ${targetAccount.Currency}`;

  const describe = ({ result, flow }: BulkTransferRow): string => {
    const isOutflow = Boolean(flow?.isOutflow);
    if (result.kind === 'skip') return skipMessage(result.reason);
    if (result.kind === 'create') {
      const amount = targetAmount(result.counterpartAmount, isOutflow);
      return t`Adds ${amount} to ${targetAccount.Name}`;
    }
    const { match } = result;
    const title = match.payee || match.transaction.Memo || '—';
    const date = formatShortDate(match.transaction.Date);
    const amount = targetAmount(match.amount, isOutflow);
    return t`Links to ${title}, ${date}, ${amount}`;
  };

  return (
    <ul className="divide-y rounded-md border" aria-label={t`Preview`}>
      {rows.map((row) => {
        const Icon = RESULT_ICONS[row.result.kind];
        return (
          <li
            key={row.id}
            data-result={row.result.kind}
            className={cn(
              'flex items-start gap-2.5 px-3 py-2 text-xs [contain-intrinsic-size:auto_3.25rem] [content-visibility:auto]',
              row.result.kind === 'skip' && 'bg-muted/25'
            )}
          >
            <Icon
              aria-hidden
              className={cn(
                'mt-0.5 h-3.5 w-3.5 shrink-0',
                row.result.kind === 'skip' ? 'text-muted-foreground' : 'text-primary'
              )}
            />
            <div className="min-w-0 flex-1 space-y-0.5">
              <p className="truncate font-medium text-foreground">{row.title}</p>
              <p className="text-[11px] text-muted-foreground">
                {formatShortDate(row.date)} · {describe(row)}
              </p>
            </div>
            {row.flow && (
              <span
                className={cn(
                  'shrink-0 font-mono font-medium tabular-nums',
                  row.flow.isOutflow ? 'text-destructive' : 'text-success'
                )}
              >
                {row.flow.isOutflow ? '-' : '+'}
                {formatNativeAmount(row.flow.amount, ownAccount.Currency)}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
});
