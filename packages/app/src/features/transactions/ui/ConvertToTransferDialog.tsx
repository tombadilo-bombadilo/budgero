import * as React from 'react';
import { parseISO } from 'date-fns';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { ArrowLeftRight, Check, Info, Link2, Plus, Search } from 'lucide-react';
import type { Account, TransferLinkCandidate } from '@budgero/core/browser';
import { formatNativeAmount } from '@entities/currency/lib/currency-utils';
import { formatExchangeRate } from '@entities/currency/lib/exchange-rate-format';
import { ExchangeDifferenceNote } from '@entities/currency/ui/ExchangeDifferenceNote';
import { formatDate } from '@shared/lib/date-format';
import { cn } from '@shared/lib/utils';
import { Badge } from '@shared/ui/badge';
import { Button } from '@shared/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@shared/ui/dialog';
import { Input } from '@shared/ui/input';
import { Label } from '@shared/ui/label';
import { RadioGroup, RadioGroupItem } from '@shared/ui/radio-group';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@shared/ui/select';
import { Spinner } from '@shared/ui/spinner';
import { calculateImpliedTransferRate } from '@features/transactions/ui/add-transaction/add-transaction.utils';
import { conversionReplacesCategory } from '@features/transactions/lib/transfer-payee-options';
import type {
  ConvertibleTransaction,
  RankedTransferLinkCandidate,
} from '@features/transactions/lib/transfer-conversion';

export interface TransferConversionSource {
  transaction: ConvertibleTransaction;
  ownAccount: Account;
  flow: { isOutflow: boolean; amount: number };
  payee: string;
  categoryName: string;
}

export interface TargetAccountData {
  counterpartAmount: number | null;
  candidates: RankedTransferLinkCandidate[];
}

export type TransferConversionChoice =
  | {
      mode: 'link';
      targetAccount: Account;
      candidateId: number;
      candidateCategory: string;
    }
  | {
      mode: 'create';
      targetAccount: Account;
      counterpartAmount: number;
    };

interface ConvertToTransferDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  source: TransferConversionSource | null;
  accounts: Account[];
  initialTargetAccountId: number | null;
  initialCandidate: TransferLinkCandidate | null;
  loadTargetData: (targetAccount: Account, search: string) => Promise<TargetAccountData>;
  onConfirm: (choice: TransferConversionChoice) => Promise<boolean>;
  isSubmitting: boolean;
}

type ConversionMode = 'link' | 'create';

const EMPTY_CANDIDATES: RankedTransferLinkCandidate[] = [];

function formatShortDate(iso: string): string {
  try {
    return formatDate(parseISO(iso.slice(0, 10)), 'MMM d, yyyy');
  } catch {
    return iso.slice(0, 10);
  }
}

export function ConvertToTransferDialog({
  open,
  onOpenChange,
  source,
  accounts,
  initialTargetAccountId,
  initialCandidate,
  loadTargetData,
  onConfirm,
  isSubmitting,
}: ConvertToTransferDialogProps) {
  const { t } = useLingui();

  const [targetAccountId, setTargetAccountId] = React.useState<number | null>(
    initialTargetAccountId
  );
  const [mode, setMode] = React.useState<ConversionMode>(initialCandidate ? 'link' : 'create');
  const [search, setSearch] = React.useState('');
  const [selectedCandidateId, setSelectedCandidateId] = React.useState<number | null>(
    initialCandidate?.ID ?? null
  );
  const [targetData, setTargetData] = React.useState<TargetAccountData | null>(null);
  const [isLoadingTarget, setIsLoadingTarget] = React.useState(false);

  const loadSeqRef = React.useRef(0);
  const modeInitializedForAccountRef = React.useRef<number | null>(null);

  const eligibleTargetAccounts = React.useMemo(() => {
    if (!source) return [];
    const others = accounts.filter(
      (account) => !account.Archived && account.ID !== source.ownAccount.ID
    );
    return [
      ...others.filter((account) => Boolean(account.OnBudget)),
      ...others.filter((account) => !account.OnBudget),
    ];
  }, [accounts, source]);

  const targetAccount = React.useMemo(
    () => eligibleTargetAccounts.find((account) => account.ID === targetAccountId) ?? null,
    [eligibleTargetAccounts, targetAccountId]
  );

  // Reset local state whenever a new conversion session opens.
  const sourceId = source?.transaction.ID ?? null;
  const initialCandidateId = initialCandidate?.ID ?? null;
  React.useEffect(() => {
    if (!open || sourceId === null) {
      setTargetData(null);
      setIsLoadingTarget(false);
      modeInitializedForAccountRef.current = null;
      return;
    }
    setTargetAccountId(initialTargetAccountId);
    setSearch('');
    setSelectedCandidateId(initialCandidateId);
    setMode(initialCandidateId !== null ? 'link' : 'create');
    modeInitializedForAccountRef.current = null;
  }, [open, sourceId, initialTargetAccountId, initialCandidateId]);

  // Fetch counterpart rate and linkable transactions whenever the target account or search changes.
  React.useEffect(() => {
    if (!open || !source || !targetAccount) {
      setTargetData(null);
      setIsLoadingTarget(false);
      return;
    }

    const requestId = ++loadSeqRef.current;
    const isInitialLoadForAccount = modeInitializedForAccountRef.current !== targetAccount.ID;
    setIsLoadingTarget(true);

    void loadTargetData(targetAccount, search)
      .then((result) => {
        if (loadSeqRef.current !== requestId) return;

        // Guarantee an explicitly pre-selected pair (e.g. from selecting two rows) stays visible.
        let mergedCandidates = result.candidates;
        if (
          initialCandidate &&
          targetAccount.ID === initialTargetAccountId &&
          !search.trim() &&
          !mergedCandidates.some((c) => c.ID === initialCandidate.ID)
        ) {
          mergedCandidates = [
            { ...initialCandidate, isSuggested: true, dayDistance: 0 },
            ...mergedCandidates,
          ];
        }

        setTargetData({
          counterpartAmount: result.counterpartAmount,
          candidates: mergedCandidates,
        });

        if (isInitialLoadForAccount) {
          modeInitializedForAccountRef.current = targetAccount.ID;
          if (initialCandidate && targetAccount.ID === initialTargetAccountId) {
            setMode('link');
            setSelectedCandidateId(initialCandidate.ID);
          } else if (mergedCandidates[0]?.isSuggested) {
            setMode('link');
            setSelectedCandidateId(mergedCandidates[0].ID);
          } else if (result.counterpartAmount === null && mergedCandidates.length > 0) {
            setMode('link');
            setSelectedCandidateId(mergedCandidates[0].ID);
          } else {
            setMode('create');
            setSelectedCandidateId(mergedCandidates[0]?.ID ?? null);
          }
        }
      })
      .finally(() => {
        if (loadSeqRef.current === requestId) {
          setIsLoadingTarget(false);
        }
      });
  }, [
    open,
    source,
    targetAccount,
    search,
    loadTargetData,
    initialCandidate,
    initialTargetAccountId,
  ]);

  const candidates = targetData?.candidates ?? EMPTY_CANDIDATES;
  const selectedCandidate = React.useMemo(
    () => candidates.find((candidate) => candidate.ID === selectedCandidateId) ?? null,
    [candidates, selectedCandidateId]
  );

  const sameCurrency =
    Boolean(source && targetAccount) && source!.ownAccount.Currency === targetAccount!.Currency;
  const counterpartAmount = targetData?.counterpartAmount ?? null;
  const createUnavailable = Boolean(
    targetAccount && !isLoadingTarget && counterpartAmount === null
  );

  const sourceReplacesCategory = Boolean(
    source &&
    targetAccount &&
    conversionReplacesCategory(
      {
        Category: source.categoryName,
        CategoryID: source.transaction.CategoryID,
        AccountOnBudget: Boolean(source.ownAccount.OnBudget),
      },
      Boolean(targetAccount.OnBudget)
    )
  );
  const candidateReplacesCategory = Boolean(
    mode === 'link' &&
    source &&
    targetAccount &&
    selectedCandidate &&
    Boolean(source.ownAccount.OnBudget) &&
    Boolean(targetAccount.OnBudget) &&
    selectedCandidate.Category &&
    selectedCandidate.Category !== 'Transfers' &&
    selectedCandidate.Category !== 'Uncategorized'
  );

  const impliedRate = React.useMemo(() => {
    if (!source || !targetAccount || !selectedCandidate || sameCurrency) return null;
    const sourceCurrency = source.flow.isOutflow
      ? source.ownAccount.Currency
      : targetAccount.Currency;
    const destinationCurrency = source.flow.isOutflow
      ? targetAccount.Currency
      : source.ownAccount.Currency;
    const sourceAmount = source.flow.isOutflow
      ? source.flow.amount
      : selectedCandidate.AmountNative;
    const receivedAmount = source.flow.isOutflow
      ? selectedCandidate.AmountNative
      : source.flow.amount;
    const rate = calculateImpliedTransferRate({
      sourceAmount,
      receivedAmount,
      sourceCurrency,
      destinationCurrency,
    });
    return rate
      ? { rate, sourceCurrency, destinationCurrency, sourceAmount, receivedAmount }
      : null;
  }, [sameCurrency, selectedCandidate, source, targetAccount]);
  const bothOnBudget = Boolean(source?.ownAccount.OnBudget) && Boolean(targetAccount?.OnBudget);

  const canSubmit = Boolean(
    source &&
    targetAccount &&
    !isLoadingTarget &&
    !isSubmitting &&
    (mode === 'link' ? selectedCandidate !== null : counterpartAmount !== null)
  );

  const handleModeChange = (next: ConversionMode) => {
    setMode(next);
    if (next === 'link' && selectedCandidateId === null && candidates.length > 0) {
      setSelectedCandidateId(candidates[0].ID);
    }
  };

  const handleTargetAccountChange = (value: string) => {
    const nextId = Number(value);
    if (!Number.isFinite(nextId)) return;
    setTargetAccountId(nextId);
    setSearch('');
    setSelectedCandidateId(null);
    modeInitializedForAccountRef.current = null;
  };

  const handleConfirm = async () => {
    if (!targetAccount || !canSubmit) return;
    const ok =
      mode === 'link' && selectedCandidate
        ? await onConfirm({
            mode: 'link',
            targetAccount,
            candidateId: selectedCandidate.ID,
            candidateCategory: selectedCandidate.Category,
          })
        : counterpartAmount !== null
          ? await onConfirm({
              mode: 'create',
              targetAccount,
              counterpartAmount,
            })
          : false;
    if (ok) {
      onOpenChange(false);
    }
  };

  const sourceLabel = source ? source.payee || source.transaction.Memo || '—' : '';
  const sourceSign = source?.flow.isOutflow ? '-' : '+';
  const candidateSign = source?.flow.isOutflow ? '+' : '-';

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ArrowLeftRight className="h-4 w-4 text-primary" />
            <Trans>Convert to transfer</Trans>
          </DialogTitle>
          <DialogDescription>
            <Trans>
              Link this transaction with an existing one in another account, or create a new
              matching leg.
            </Trans>
          </DialogDescription>
        </DialogHeader>

        {source && (
          <div className="space-y-4">
            {/* Source transaction summary */}
            <div className="rounded-md border bg-muted/25 p-3">
              <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                <span className="truncate font-medium text-foreground">
                  {source.flow.isOutflow
                    ? t`Outflow from ${source.ownAccount.Name}`
                    : t`Inflow to ${source.ownAccount.Name}`}
                </span>
                <span className="shrink-0">{formatShortDate(source.transaction.Date)}</span>
              </div>
              <div className="mt-1 flex items-baseline justify-between gap-3">
                <span className="min-w-0 truncate text-sm text-muted-foreground">
                  {sourceLabel}
                </span>
                <span
                  className={cn(
                    'shrink-0 font-mono text-sm font-semibold',
                    source.flow.isOutflow ? 'text-destructive' : 'text-success'
                  )}
                >
                  {sourceSign}
                  {formatNativeAmount(source.flow.amount, source.ownAccount.Currency)}{' '}
                  {source.ownAccount.Currency}
                </span>
              </div>
            </div>

            {/* Target account selector */}
            <div className="space-y-1.5">
              <Label htmlFor="transfer-target-account">
                {source.flow.isOutflow ? (
                  <Trans>Transfer to account</Trans>
                ) : (
                  <Trans>Transfer from account</Trans>
                )}
              </Label>
              <Select
                value={targetAccountId !== null ? String(targetAccountId) : ''}
                onValueChange={handleTargetAccountChange}
                disabled={isSubmitting}
              >
                <SelectTrigger id="transfer-target-account" className="w-full">
                  <SelectValue placeholder={t`Select target account`} />
                </SelectTrigger>
                <SelectContent>
                  {eligibleTargetAccounts.map((account) => (
                    <SelectItem key={account.ID} value={String(account.ID)}>
                      <span className="flex items-center gap-2">
                        <span>{account.Name}</span>
                        {account.Currency !== source.ownAccount.Currency && (
                          <span className="text-xs text-muted-foreground">
                            ({account.Currency})
                          </span>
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

            {/* Category replacement notice */}
            {(sourceReplacesCategory || candidateReplacesCategory) && (
              <div className="flex items-start gap-2 rounded-md border border-border/70 bg-muted/30 p-2.5 text-xs text-muted-foreground">
                <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
                <p>
                  {sourceReplacesCategory &&
                  candidateReplacesCategory &&
                  source.categoryName !== selectedCandidate?.Category ? (
                    <Trans>
                      Categories ({source.categoryName} and {selectedCandidate?.Category}) will be
                      replaced with Transfers so neither side counts as spending.
                    </Trans>
                  ) : sourceReplacesCategory ? (
                    <Trans>
                      This replaces the category ({source.categoryName}) with Transfers, so the
                      amount no longer counts as spending.
                    </Trans>
                  ) : (
                    <Trans>
                      The linked transaction&apos;s category ({selectedCandidate?.Category}) will be
                      replaced with Transfers, so it no longer counts as spending.
                    </Trans>
                  )}
                </p>
              </div>
            )}

            {/* Mode selection: Link existing vs Create new */}
            {targetAccount && (
              <RadioGroup
                value={mode}
                onValueChange={(value) => handleModeChange(value as ConversionMode)}
                aria-label={t`Other side of the transfer`}
                className="gap-3"
              >
                {/* Option 1: Link existing transaction */}
                <div
                  className={cn(
                    'rounded-md border transition-colors',
                    mode === 'link' ? 'border-primary/60 bg-primary/[0.03]' : 'border-border'
                  )}
                >
                  <label
                    htmlFor="transfer-mode-link"
                    className="flex cursor-pointer items-start gap-3 p-3"
                  >
                    <RadioGroupItem id="transfer-mode-link" value="link" className="mt-0.5" />
                    <span className="min-w-0 flex-1 space-y-0.5">
                      <span className="flex items-center gap-1.5 text-sm font-medium">
                        <Link2 className="h-3.5 w-3.5 text-muted-foreground" />
                        <Trans>Link an existing transaction</Trans>
                        {!isLoadingTarget && !search.trim() && candidates.length > 0 && (
                          <Badge
                            variant="secondary"
                            className="ml-auto h-4 shrink-0 px-1.5 text-[10px] font-normal"
                          >
                            {plural(candidates.length, {
                              one: '# available',
                              other: '# available',
                            })}
                          </Badge>
                        )}
                      </span>
                      <span className="block text-xs text-muted-foreground">
                        {source.flow.isOutflow ? (
                          <Trans>
                            Pair with an existing inflow in {targetAccount.Name} instead of creating
                            a duplicate.
                          </Trans>
                        ) : (
                          <Trans>
                            Pair with an existing outflow in {targetAccount.Name} instead of
                            creating a duplicate.
                          </Trans>
                        )}
                      </span>
                    </span>
                  </label>

                  {mode === 'link' && (
                    <div className="space-y-2 border-t px-3 pb-3 pt-2.5">
                      <div className="relative">
                        <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
                        <Input
                          type="search"
                          value={search}
                          onChange={(event) => setSearch(event.target.value)}
                          placeholder={t`Search ${targetAccount.Name} by payee, memo, or date…`}
                          className="h-8 pl-8 text-xs"
                          aria-label={t`Search transactions in ${targetAccount.Name}`}
                        />
                      </div>

                      {isLoadingTarget ? (
                        <div className="flex min-h-20 items-center justify-center">
                          <Spinner size="sm" />
                        </div>
                      ) : candidates.length === 0 ? (
                        <p className="py-4 text-center text-xs text-muted-foreground">
                          {search.trim() ? (
                            <Trans>No matching transactions found in {targetAccount.Name}.</Trans>
                          ) : sameCurrency ? (
                            source.flow.isOutflow ? (
                              <Trans>
                                No unlinked inflows of{' '}
                                {formatNativeAmount(source.flow.amount, targetAccount.Currency)}{' '}
                                {targetAccount.Currency} found in {targetAccount.Name}.
                              </Trans>
                            ) : (
                              <Trans>
                                No unlinked outflows of{' '}
                                {formatNativeAmount(source.flow.amount, targetAccount.Currency)}{' '}
                                {targetAccount.Currency} found in {targetAccount.Name}.
                              </Trans>
                            )
                          ) : source.flow.isOutflow ? (
                            <Trans>No eligible inflows found in {targetAccount.Name}.</Trans>
                          ) : (
                            <Trans>No eligible outflows found in {targetAccount.Name}.</Trans>
                          )}
                        </p>
                      ) : (
                        <div
                          className="max-h-52 space-y-1 overflow-y-auto pr-0.5"
                          role="listbox"
                          aria-label={t`Transactions in ${targetAccount.Name}`}
                        >
                          {candidates.map((candidate) => {
                            const isSelected = candidate.ID === selectedCandidateId;
                            const title = candidate.Payee || candidate.Memo || '—';
                            const subtitle =
                              candidate.Payee && candidate.Memo ? candidate.Memo : null;
                            return (
                              <button
                                key={candidate.ID}
                                type="button"
                                role="option"
                                aria-selected={isSelected}
                                onClick={() => {
                                  setMode('link');
                                  setSelectedCandidateId(candidate.ID);
                                }}
                                className={cn(
                                  'flex w-full items-start gap-2.5 rounded-md border px-2.5 py-2 text-left text-xs transition-colors',
                                  isSelected
                                    ? 'border-primary bg-primary/10'
                                    : 'border-transparent bg-background/70 hover:border-border hover:bg-muted/50'
                                )}
                              >
                                <span
                                  className={cn(
                                    'mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border',
                                    isSelected
                                      ? 'border-primary bg-primary text-primary-foreground'
                                      : 'border-muted-foreground/40'
                                  )}
                                >
                                  {isSelected && <Check className="h-2.5 w-2.5" />}
                                </span>
                                <span className="min-w-0 flex-1 space-y-0.5">
                                  <span className="flex items-center gap-1.5">
                                    <span className="truncate font-medium text-foreground">
                                      {title}
                                    </span>
                                    {candidate.isSuggested && (
                                      <Badge
                                        variant="secondary"
                                        className="h-4 shrink-0 px-1.5 text-[10px] font-normal"
                                      >
                                        <Trans>Suggested</Trans>
                                      </Badge>
                                    )}
                                  </span>
                                  <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                                    <span className="shrink-0">
                                      {formatShortDate(candidate.Date)}
                                    </span>
                                    {subtitle && (
                                      <>
                                        <span>·</span>
                                        <span className="truncate">{subtitle}</span>
                                      </>
                                    )}
                                    {candidate.Category &&
                                      candidate.Category !== 'Uncategorized' && (
                                        <>
                                          <span>·</span>
                                          <span className="truncate">{candidate.Category}</span>
                                        </>
                                      )}
                                  </span>
                                </span>
                                <span
                                  className={cn(
                                    'shrink-0 font-mono font-medium',
                                    source.flow.isOutflow ? 'text-success' : 'text-destructive'
                                  )}
                                >
                                  {candidateSign}
                                  {formatNativeAmount(
                                    candidate.AmountNative,
                                    targetAccount.Currency
                                  )}{' '}
                                  {targetAccount.Currency}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      )}

                      {impliedRate && (
                        <p className="text-[11px] text-muted-foreground">
                          <Trans>
                            Implied rate: 1 {impliedRate.sourceCurrency} ={' '}
                            {formatExchangeRate(impliedRate.rate)} {impliedRate.destinationCurrency}
                          </Trans>
                        </p>
                      )}
                      {impliedRate && mode === 'link' && (
                        <ExchangeDifferenceNote
                          sentAmount={impliedRate.sourceAmount}
                          receivedAmount={impliedRate.receivedAmount}
                          sourceCurrency={impliedRate.sourceCurrency}
                          destinationCurrency={impliedRate.destinationCurrency}
                          affectsReadyToAssign={bothOnBudget}
                        />
                      )}
                    </div>
                  )}
                </div>

                {/* Option 2: Create a new matching leg */}
                <div
                  className={cn(
                    'rounded-md border transition-colors',
                    mode === 'create' ? 'border-primary/60 bg-primary/[0.03]' : 'border-border',
                    createUnavailable && 'opacity-70'
                  )}
                >
                  <label
                    htmlFor="transfer-mode-create"
                    className={cn(
                      'flex items-start gap-3 p-3',
                      createUnavailable ? 'cursor-not-allowed' : 'cursor-pointer'
                    )}
                  >
                    <RadioGroupItem
                      id="transfer-mode-create"
                      value="create"
                      disabled={createUnavailable}
                      className="mt-0.5"
                    />
                    <span className="min-w-0 flex-1 space-y-0.5">
                      <span className="flex items-center gap-1.5 text-sm font-medium">
                        <Plus className="h-3.5 w-3.5 text-muted-foreground" />
                        <Trans>Create a new transaction</Trans>
                      </span>
                      <span className="block text-xs text-muted-foreground">
                        {isLoadingTarget ? (
                          <Trans>Calculating matching leg…</Trans>
                        ) : createUnavailable ? (
                          <Trans>
                            Exchange rate unavailable between {source.ownAccount.Currency} and{' '}
                            {targetAccount.Currency}. Link an existing transaction instead, or add a
                            manual rate.
                          </Trans>
                        ) : sameCurrency && counterpartAmount !== null ? (
                          <Trans>
                            Adds a new matching transaction of{' '}
                            {formatNativeAmount(counterpartAmount, targetAccount.Currency)}{' '}
                            {targetAccount.Currency} to {targetAccount.Name}.
                          </Trans>
                        ) : counterpartAmount !== null ? (
                          <Trans>
                            Adds a new matching transaction of{' '}
                            {formatNativeAmount(counterpartAmount, targetAccount.Currency)}{' '}
                            {targetAccount.Currency} to {targetAccount.Name} using the exchange
                            rate.
                          </Trans>
                        ) : null}
                      </span>
                    </span>
                  </label>
                </div>
              </RadioGroup>
            )}
          </div>
        )}

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={isSubmitting}
          >
            <Trans>Cancel</Trans>
          </Button>
          <Button type="button" onClick={() => void handleConfirm()} disabled={!canSubmit}>
            {isSubmitting ? (
              <>
                <Spinner size="sm" />
                <Trans>Converting…</Trans>
              </>
            ) : mode === 'link' ? (
              <Trans>Link transfer</Trans>
            ) : (
              <Trans>Convert to transfer</Trans>
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
