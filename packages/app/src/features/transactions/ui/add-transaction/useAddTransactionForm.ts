import { useLingui } from '@lingui/react/macro';
/**
 * useAddTransactionForm Hook
 *
 * Custom hook that wraps and consolidates form state for the AddTransactionForm.
 * Combines the base useTransactionForm hook with additional local state and derived values.
 */

import * as React from 'react';
import { toast } from 'sonner';

import { useConnectivity } from '@shared/hooks/useConnectivity';
import { useActiveSpaceId } from '@shared/runtime/runtime-provider';
import { getLastUsedTransactionStorageKey } from '@features/transactions/lib/last-used-storage';
import { resolveCategoryId } from '@features/transactions/lib/category-selection';
import {
  useTransactionForm,
  type TransactionFormInitialValues,
} from '@features/transactions/api/useTransactionForm';
import { isCashAccount } from '@entities/account/lib/cash-account';
import { getExchangeRate, getLocalOrManualRate } from '@entities/currency/lib/currency-utils';
import { buildCurrencyLocalizer, useUiStore } from '@shared/store/useUiStore';
import { useCategories } from '@entities/category/api/useCategories';
import { useLabels } from '@entities/label/api/useLabels';
import { useActiveAccounts } from '@entities/account/api/useActiveAccounts';
import {
  asMilli,
  convertScaled,
  isAccountOnBudget,
  resolveTransferPayees,
  transferInvolvesOffBudgetAccount,
  type RecurringSplitLine,
} from '@budgero/core/browser';
import type { AddTransferRequest } from '@features/transactions/api/useAddTransactionHandler';
import type {
  AddTransactionSplitLine,
  AddTransferResult,
} from '@entities/transaction/api/useTransactions';
import { ZERO_MILLI, type MilliUnits } from '@shared/lib/currency/milli';
import { useAutofillIntegration } from './useAutofillIntegration';

import type { SplitLine } from '../form';
import {
  missingReceivedMessage,
  needsReceivedAmount,
  splitLineCategoryMode,
} from '../../lib/split-transfer';
import {
  convertAmountToFlow,
  validateTransaction,
  validateSplitTotal,
  generateTransferId,
  formatTransferMemo,
  getCurrentDate,
  calculateSplitRemaining,
  calculateTransferRateOverrides,
  calculateImpliedTransferRate,
  resolveTransferCategoryIds,
  type TransactionField,
} from './add-transaction.utils';
import type { TransactionType } from '../form/TransactionTypeSelector';
import { confirmReconciledChange } from '../reconciled-edit/reconciled-edit-confirm';
import { addChanges } from '../reconciled-edit/reconcile-guard';

export interface UseAddTransactionFormOptions {
  budgetId: number;
  selectedAccountId?: number;
  /** Added from this account's own page: the type's last-used account doesn't replace it. */
  keepSelectedAccount?: boolean;
  onAddTransaction: (
    date: Date | null,
    /** 0 = uncategorized. */
    categoryId: number,
    memo: string,
    payee: string,
    outflow: number, // milliunits
    inflow: number, // milliunits
    accountId: number,
    labelId: number | null,
    transferId: string | null,
    keepDialogOpen?: boolean,
    exchangeRateOverride?: number | null,
    /** Split lines: the parent and its lines are added as one op. */
    splits?: AddTransactionSplitLine[],
    /** Optional time of day ('HH:MM'); '' for none. */
    time?: string,
    /** Save it as cleared. */
    cleared?: boolean
  ) => Promise<number>;
  onAddTransfer: (request: AddTransferRequest) => Promise<AddTransferResult>;
  onCancel: () => void;
  initialValues?: TransactionFormInitialValues;
  /** Split lines to start with (e.g. a recurring template's); split mode is on when set. */
  initialSplitLines?: SplitLine[];
  disableLastUsed?: boolean;
  disableAutofill?: boolean;
  disableCurrencyConversion?: boolean;
  /** A required field is missing: the form can move focus to it. */
  onInvalidField?: (field: TransactionField) => void;
  /** Saved with "add another": what was saved, before the form is cleared. */
  onSavedAnother?: (saved: SavedTransactionSummary) => void;
}

/** What a save with "add another" recorded, to confirm it in the cleared form. */
export interface SavedTransactionSummary {
  /** Milliunits, in the account currency. */
  amount: MilliUnits;
  transactionType: TransactionType;
  category: string;
  payee: string;
  date: Date | null;
}

export function useAddTransactionForm({
  budgetId,
  selectedAccountId,
  keepSelectedAccount = false,
  onAddTransaction,
  onAddTransfer,
  onCancel,
  initialValues,
  initialSplitLines,
  disableLastUsed = false,
  disableAutofill = false,
  disableCurrencyConversion = false,
  onInvalidField,
  onSavedAnother,
}: UseAddTransactionFormOptions) {
  const { t } = useLingui();

  const spaceId = useActiveSpaceId();
  const form = useTransactionForm({
    lastUsedStorageKey: getLastUsedTransactionStorageKey(spaceId, budgetId),
    selectedAccountId,
    initialValues,
    disableLastUsed,
  });

  // Destructure setters for use in effects (stable references)
  const {
    setPayee,
    setCategory,
    setFromAccount,
    setLabelId,
    setConvertedAmount,
    setLoadingRate,
    setPendingRatePair,
    setShowRatePrompt,
    previousTransactionType,
  } = form;

  // Split mode state (kept local as it's UI-specific)
  const [isSplit, setIsSplit] = React.useState(Boolean(initialSplitLines?.length));
  const [splitLines, setSplitLines] = React.useState<SplitLine[]>(initialSplitLines ?? []);

  // Track the resolved exchange rate for the currency conversion notice
  const [resolvedRate, setResolvedRate] = React.useState<number | null>(null);
  const [receivedAmount, setReceivedAmount] = React.useState<number | null>(null);

  const { data: categories = [], isLoading: categoriesLoading } = useCategories(budgetId);
  const { labels, isSuccess: labelsLoaded } = useLabels(budgetId);
  // Hide archived accounts from the add-transaction picker; they remain visible in history.
  const { data: accounts, isLoading: accountsLoading } = useActiveAccounts(budgetId);

  const { clerkToken, apiReachable } = useConnectivity();
  const canUseCurrencyApi = clerkToken && apiReachable;

  const selectedBudget = useUiStore((state) => state.selectedBudget);
  const globalLocalizer = useUiStore((state) => state.globalLocalizer);

  const selectedAccount = React.useMemo(() => {
    return accounts.find((acc) => acc.ID.toString() === form.selectedFromAccount);
  }, [accounts, form.selectedFromAccount]);

  // There is no bank to confirm cash: a transaction in a Cash account starts
  // cleared. For a transfer the switch is about the other side; the ops layer
  // clears the cash leg.
  const clearedByDefault = !form.isTransfer && isCashAccount(selectedAccount);
  const cleared = form.cleared ?? clearedByDefault;
  // Uncleared is only spelled out where the default is cleared.
  const savedCleared = cleared || (clearedByDefault ? false : undefined);

  const toAccount = React.useMemo(() => {
    if (form.isTransfer && form.selectedToAccount) {
      return accounts.find((acc) => acc.ID.toString() === form.selectedToAccount);
    }
    return null;
  }, [form.isTransfer, form.selectedToAccount, accounts]);

  // Amounts are entered in the ACCOUNT's currency (accounts can differ from
  // the budget's display currency). When no account is selected yet — or a
  // legacy account has an empty Currency — fall back to the budget's display
  // currency, never a hardcoded USD.
  const currencyCode = selectedAccount?.Currency || selectedBudget?.DisplayCurrency || 'USD';
  const splitLocalizer = React.useMemo(
    () =>
      (selectedBudget?.NumberFormat
        ? buildCurrencyLocalizer(currencyCode, selectedBudget.NumberFormat)
        : null) ?? globalLocalizer,
    [currencyCode, globalLocalizer, selectedBudget?.NumberFormat]
  );

  const needsCurrencyConversion = React.useMemo(() => {
    if (disableCurrencyConversion) return false;
    if (!form.isTransfer) return false;
    if (!selectedAccount || !toAccount) return false;
    return selectedAccount.Currency !== toAccount.Currency;
  }, [disableCurrencyConversion, form.isTransfer, selectedAccount, toAccount]);

  // A non-transfer in a foreign-currency account is booked in the budget
  // currency too; the user may type that amount to pin the rate (e.g. cash
  // swapped at a rounded rate). It reuses the transfer's received-amount state.
  const needsBudgetConversion = React.useMemo(() => {
    if (disableCurrencyConversion || form.isTransfer) return false;
    const budgetCurrency = selectedBudget?.DisplayCurrency;
    return Boolean(
      selectedAccount && budgetCurrency && selectedAccount.Currency !== budgetCurrency
    );
  }, [
    disableCurrencyConversion,
    form.isTransfer,
    selectedAccount,
    selectedBudget?.DisplayCurrency,
  ]);
  const conversionTargetCurrency = form.isTransfer
    ? (toAccount?.Currency ?? null)
    : needsBudgetConversion
      ? (selectedBudget?.DisplayCurrency ?? null)
      : null;

  React.useEffect(() => {
    setReceivedAmount(null);
  }, [form.transactionType, form.selectedFromAccount, form.selectedToAccount]);

  const transferInvolvesOffBudget = React.useMemo(() => {
    if (!form.isTransfer) return false;
    const fromAcc = accounts.find((a) => a.ID.toString() === form.selectedFromAccount);
    const toAcc = accounts.find((a) => a.ID.toString() === form.selectedToAccount);
    return Boolean(fromAcc && toAcc && transferInvolvesOffBudgetAccount(fromAcc, toAcc));
  }, [form.isTransfer, form.selectedFromAccount, form.selectedToAccount, accounts]);

  React.useEffect(() => {
    if (form.isTransfer && !transferInvolvesOffBudget && form.payee) {
      setPayee('');
    }
  }, [form.isTransfer, form.payee, setPayee, transferInvolvesOffBudget]);

  const splitNet = React.useMemo(
    () => splitLines.reduce((sum, line) => sum + (line.inflow || 0) - (line.outflow || 0), 0),
    [splitLines]
  );

  const parentSigned = React.useMemo(() => {
    const amt = form.amount ?? 0;
    if (form.isTransfer) return 0;
    return form.isInflow ? amt : -Number(amt);
  }, [form.isInflow, form.isTransfer, form.amount]);

  const remaining = calculateSplitRemaining(parentSigned, splitNet, form.isTransfer);

  // Track the last prefilled state to avoid re-prefilling when user clears fields
  // We store both transaction type AND a key representing the lastUsed data
  const lastPrefillKey = React.useRef<string | null>(null);

  // Prefill with last-used fields - only when transaction type or lastUsed data changes
  React.useEffect(() => {
    if (!form.rememberLast) {
      previousTransactionType.current = form.transactionType;
      return;
    }
    if (!labelsLoaded || categoriesLoading || accountsLoading) return;

    const lu = form.lastUsed[form.transactionType] || {};

    // Create a key that represents the current prefill state
    // This changes when transaction type changes OR when lastUsed data is loaded/updated
    const currentPrefillKey = `${form.transactionType}:${lu.payee || ''}:${lu.category || ''}:${lu.categoryId || ''}:${lu.accountId || ''}:${lu.labelId || ''}`;

    // Skip if we've already prefilled with this exact data
    if (lastPrefillKey.current === currentPrefillKey) {
      return;
    }

    lastPrefillKey.current = currentPrefillKey;

    if (lu.payee) setPayee(lu.payee);
    const lastCategory = lu.category ?? '';
    const lastCategoryId =
      !form.isTransfer && !isSplit && lastCategory
        ? resolveCategoryId(categories, lastCategory, lu.categoryId)
        : null;
    if (lastCategoryId !== null) {
      setCategory(lastCategory, lastCategoryId);
    }
    if (typeof lu.labelId === 'number') {
      setLabelId(labels.some((label) => label.ID === lu.labelId) ? lu.labelId : null);
    } else if (lu.labelId === null) {
      // Remembered "No label" — restore it explicitly so a stale label can't linger.
      setLabelId(null);
    }
    const lastAccount = lu.accountId;
    const previousAccount = form.lastUsed[previousTransactionType.current]?.accountId;
    const onOwnPage = keepSelectedAccount && form.selectedFromAccount === String(selectedAccountId);
    const shouldApplyLastAccount =
      lastAccount &&
      !onOwnPage &&
      accounts.some((account) => account.ID.toString() === lastAccount) &&
      (!form.selectedFromAccount || form.selectedFromAccount === previousAccount);
    if (shouldApplyLastAccount) {
      setFromAccount(lastAccount);
    }
    previousTransactionType.current = form.transactionType;
  }, [
    form.transactionType,
    form.lastUsed,
    form.rememberLast,
    isSplit,
    form.isTransfer,
    form.selectedFromAccount,
    keepSelectedAccount,
    selectedAccountId,
    setPayee,
    setCategory,
    setLabelId,
    setFromAccount,
    previousTransactionType,
    accounts,
    accountsLoading,
    categories,
    categoriesLoading,
    labels,
    labelsLoaded,
  ]);

  // A remembered label may also have been deleted since the previous transaction.
  // Wait for the directory before deciding an ID is stale.
  React.useEffect(() => {
    if (
      labelsLoaded &&
      form.selectedLabelId !== null &&
      !labels.some((label) => label.ID === form.selectedLabelId)
    ) {
      setLabelId(null);
    }
  }, [form.selectedLabelId, labels, labelsLoaded, setLabelId]);

  React.useEffect(() => {
    if (form.isInflow) {
      const incomeCategory = categories.find((cat) => cat.Name === 'Income');
      if (incomeCategory && !form.selectedCategory) {
        setCategory(incomeCategory.Name, incomeCategory.ID);
      }
    }
  }, [form.isInflow, categories, form.selectedCategory, setCategory]);

  React.useEffect(() => {
    if (transferInvolvesOffBudget && !form.selectedCategory) {
      const transfersCategory = categories.find((cat) => cat.Name === 'Transfers');
      if (transfersCategory) {
        setCategory(transfersCategory.Name, transfersCategory.ID);
      }
    }
  }, [transferInvolvesOffBudget, form.selectedCategory, categories, setCategory]);

  React.useEffect(() => {
    if (selectedAccountId) {
      setFromAccount(selectedAccountId.toString());
    }
  }, [selectedAccountId, setFromAccount]);

  React.useEffect(() => {
    async function calculatePreview() {
      const targetCurrency = conversionTargetCurrency;
      if (
        !(needsCurrencyConversion || needsBudgetConversion) ||
        !form.amount ||
        !selectedAccount ||
        !targetCurrency ||
        !selectedBudget
      ) {
        setConvertedAmount(null);
        setResolvedRate(null);
        return;
      }

      if (receivedAmount !== null) {
        setConvertedAmount(receivedAmount);
        setResolvedRate(
          calculateImpliedTransferRate({
            sourceAmount: form.amount,
            receivedAmount,
            sourceCurrency: selectedAccount.Currency,
            destinationCurrency: targetCurrency,
          })
        );
        setLoadingRate(false);
        setPendingRatePair(null);
        setShowRatePrompt(false);
        return;
      }

      setLoadingRate(true);

      if (!canUseCurrencyApi) {
        const date = getCurrentDate(form.transactionDate);
        const localOrManual = await getLocalOrManualRate(
          selectedAccount.Currency,
          targetCurrency,
          date,
          selectedBudget.ID
        );
        if (!localOrManual) {
          // Transfers need the rate up front; plain transactions ask on save.
          if (form.isTransfer) {
            setPendingRatePair({ from: selectedAccount.Currency, to: targetCurrency });
            setShowRatePrompt(true);
          }
          setConvertedAmount(null);
          setLoadingRate(false);
          return;
        }
      }

      const currentDate = getCurrentDate(form.transactionDate);

      try {
        const rate = await getExchangeRate(
          selectedAccount.Currency,
          targetCurrency,
          currentDate,
          selectedBudget.ID
        );
        // money × rate crosses storage scales (crypto is sat-scale); convertScaled rounds back
        setConvertedAmount(
          rate
            ? asMilli(convertScaled(form.amount, rate, selectedAccount.Currency, targetCurrency))
            : null
        );
        setResolvedRate(rate);
      } catch (error) {
        console.error('Failed to get exchange rate:', error);
        setConvertedAmount(null);
      } finally {
        setLoadingRate(false);
      }
    }

    if (needsCurrencyConversion || needsBudgetConversion) {
      void calculatePreview();
    }
  }, [
    form.amount,
    needsCurrencyConversion,
    needsBudgetConversion,
    conversionTargetCurrency,
    selectedAccount,
    form.transactionDate,
    selectedBudget,
    canUseCurrencyApi,
    receivedAmount,
    form.isTransfer,
    setConvertedAmount,
    setLoadingRate,
    setPendingRatePair,
    setShowRatePrompt,
  ]);

  const {
    autofillAppliedFields,
    autofillAppliedSuggestions,
    resetAutofillSession,
    logAutofillApplications,
    payeeCategoryApplied,
    payeeCategorySource,
  } = useAutofillIntegration({
    form,
    categories,
    budgetId,
    selectedBudget,
    isSplit,
    disabled: disableAutofill,
  });

  // Reset form for "Add Another"
  const resetFormFields = React.useCallback(() => {
    form.setCategory('');
    // "Add another" keeps the date; a time and a cleared mark belong to one transaction.
    form.setTime('');
    form.setCleared(null);
    form.setMemo('');
    form.setPayee('');
    form.setLabelId(null);
    form.setAmount(null);
    form.setAmountTouched(false);
    form.setToAccount('');
    form.setConvertedAmount(null);
    setReceivedAmount(null);
    form.incrementAmountNonce();
    form.triggerAmountFocus();
    setIsSplit(false);
    setSplitLines([]);
    resetAutofillSession();
    // Reset prefill tracking so "remember last" can run again
    lastPrefillKey.current = null;
  }, [form, resetAutofillSession]);

  /**
   * The split lines ready to save (account-currency amounts, like the
   * parent's), or null after telling the user what is wrong with them.
   */
  const prepareSplitLines = React.useCallback(
    (
      options: { templateLines?: boolean } = {}
    ): (RecurringSplitLine & { receivedAmount?: number })[] | null => {
      const splitValidation = validateSplitTotal(remaining);
      if (!splitValidation.isValid && splitValidation.error) {
        toast.error(splitValidation.error.title, {
          description: splitValidation.error.description,
        });
        return null;
      }

      const invalidAmounts = splitLines.some(
        (line) =>
          line.inflow < 0 ||
          line.outflow < 0 ||
          (line.inflow === 0 && line.outflow === 0) ||
          (line.inflow > 0 && line.outflow > 0)
      );
      if (invalidAmounts) {
        toast.error(t`Invalid split amount`, {
          description: t`Each split line needs either an inflow or an outflow amount.`,
        });
        return null;
      }

      const parentAccount = accounts?.find((a) => a.ID.toString() === form.selectedFromAccount);
      const accountOf = (id?: number | null) =>
        id ? accounts?.find((a) => a.ID === id) : undefined;
      // Only a transfer line to an off-budget account keeps a category
      // (spending, e.g. a mortgage payment); template lines never do.
      const keepsCategory = (l: SplitLine) =>
        !options.templateLines &&
        splitLineCategoryMode(parentAccount, accountOf(l.transferAccountId)) ===
          'transfer-optional';
      if (
        form.selectedFromAccount &&
        splitLines.some(
          (l) => l.transferAccountId && String(l.transferAccountId) === form.selectedFromAccount
        )
      ) {
        toast.error(t`Invalid split line`, {
          description: t`A split line can't transfer to the transaction's own account.`,
        });
        return null;
      }

      const uncategorizedId = categories.find((c) => c.Name === 'Uncategorized')?.ID ?? null;
      const missingAssignment = splitLines.some((l) => !l.categoryId && !l.transferAccountId);
      if (missingAssignment && !uncategorizedId) {
        toast.error(t`Split requires category`, {
          description: t`Each split line needs a category. Please assign a category to every split.`,
        });
        return null;
      }

      // A transfer line to another currency needs an amount for the other
      // side (typed, or the estimate shown); only a typed one is sent and
      // pinned, an estimate leaves the mirror to the usual conversion.
      const crossCurrency = (l: SplitLine) =>
        !options.templateLines &&
        needsReceivedAmount(parentAccount?.Currency, accountOf(l.transferAccountId));
      const missingReceived = splitLines.find(
        (l) => crossCurrency(l) && !((l.receivedAmount ?? 0) > 0)
      );
      if (missingReceived) {
        toast.error(t`Invalid split line`, {
          description: missingReceivedMessage(
            accountOf(missingReceived.transferAccountId)!,
            missingReceived.inflow > 0
          ),
        });
        return null;
      }

      // The payload's categories: a transfer line keeps one only to an
      // off-budget account, so a stale hidden one never blocks the save.
      return splitLines.map((l) => {
        const receivedAmount =
          crossCurrency(l) && l.receivedAuto === false ? l.receivedAmount : undefined;
        return {
          categoryId: l.transferAccountId
            ? keepsCategory(l)
              ? (l.categoryId ?? null)
              : null
            : (l.categoryId ?? uncategorizedId),
          transferAccountId: l.transferAccountId ?? null,
          memo: l.memo ?? '',
          payee: l.payee ?? '',
          inflow: l.inflow,
          outflow: l.outflow,
          ...(receivedAmount ? { receivedAmount } : {}),
        };
      });
    },
    [t, remaining, splitLines, categories, accounts, form.selectedFromAccount]
  );

  const handleSubmit = React.useCallback(
    async (addAnother = false) => {
      const reportSavedAnother = () =>
        onSavedAnother?.({
          amount: form.amount ?? ZERO_MILLI,
          transactionType: form.transactionType,
          category: form.isTransfer ? '' : form.selectedCategory,
          payee: form.payee,
          date: form.transactionDate,
        });
      if (form.selectedLabelId !== null && !labelsLoaded) return;
      const labelId = labels.some((label) => label.ID === form.selectedLabelId)
        ? form.selectedLabelId
        : null;
      const validation = validateTransaction({
        selectedFromAccount: form.selectedFromAccount,
        selectedToAccount: form.selectedToAccount,
        selectedCategory: form.selectedCategory,
        isTransfer: form.isTransfer,
        isSplit,
      });

      if (!validation.isValid && validation.error) {
        toast.error(validation.error.title, { description: validation.error.description });
        if (validation.error.field) onInvalidField?.(validation.error.field);
        return;
      }

      // A transaction dated before an account's last reconcile changes that
      // account's reconciled history: ask first.
      const reconciledChanges = addChanges({
        date: form.transactionDate,
        accountId: parseInt(form.selectedFromAccount),
        transferAccountId: form.isTransfer ? parseInt(form.selectedToAccount) : null,
        splitTransferAccountIds:
          !form.isTransfer && isSplit ? splitLines.map((line) => line.transferAccountId) : [],
      });
      if (!(await confirmReconciledChange(reconciledChanges, 'add'))) return;

      const { inflow, outflow } = convertAmountToFlow(form.amount, form.transactionType);
      // Names aren't unique, so the picked ID is what gets saved; the payee
      // memory's ID covers a name it filled in.
      const selectedCategoryId = resolveCategoryId(
        categories,
        form.selectedCategory,
        form.selectedCategoryId,
        payeeCategorySource?.CategoryID
      );
      const uncategorizedId = categories.find((c) => c.Name === 'Uncategorized')?.ID ?? null;
      const finalCategoryId = (isSplit ? uncategorizedId : selectedCategoryId) ?? 0;

      if (form.transactionType === 'transfer') {
        const fromAccount = accounts.find((acc) => acc.ID.toString() === form.selectedFromAccount);
        const toAcc = accounts.find((acc) => acc.ID.toString() === form.selectedToAccount);
        if (fromAccount && toAcc && selectedBudget) {
          form.setCalculatingTransfer(true);

          try {
            const amt = form.amount ?? 0;
            let inflowAmount = amt;
            let sourceRateOverride: number | null = null;
            let destinationRateOverride: number | null = null;
            const { sourcePayee, destinationPayee } = resolveTransferPayees(
              fromAccount,
              toAcc,
              form.payee
            );

            if (fromAccount.Currency !== toAcc.Currency) {
              const currentDate = getCurrentDate(form.transactionDate);
              if (receivedAmount !== null) {
                inflowAmount = receivedAmount;
                const budgetCurrency = selectedBudget.DisplayCurrency;
                const needsSourceBudgetRate =
                  fromAccount.Currency !== budgetCurrency && toAcc.Currency !== budgetCurrency;
                const sourceToBudgetRate = needsSourceBudgetRate
                  ? await getExchangeRate(
                      fromAccount.Currency,
                      budgetCurrency,
                      currentDate,
                      selectedBudget.ID
                    )
                  : null;

                if (needsSourceBudgetRate && !sourceToBudgetRate) {
                  toast.error(t`Exchange rate unavailable`, {
                    description: t`A ${fromAccount.Currency} to ${budgetCurrency} rate is required to save the received amount.`,
                  });
                  return;
                }

                ({ sourceRateOverride, destinationRateOverride } = calculateTransferRateOverrides({
                  sourceAmount: amt,
                  receivedAmount,
                  sourceCurrency: fromAccount.Currency,
                  destinationCurrency: toAcc.Currency,
                  budgetCurrency,
                  sourceToBudgetRate,
                }));
              } else {
                const rate = await getExchangeRate(
                  fromAccount.Currency,
                  toAcc.Currency,
                  currentDate,
                  selectedBudget.ID
                );
                if (rate) {
                  // money × rate crosses storage scales (crypto is sat-scale)
                  inflowAmount = asMilli(
                    convertScaled(amt, rate, fromAccount.Currency, toAcc.Currency)
                  );
                }
              }
            }

            const transferMemo = formatTransferMemo({
              fromAccountName: fromAccount.Name,
              toAccountName: toAcc.Name,
              memo: form.memo,
              amount: amt,
              convertedAmount: inflowAmount,
              fromCurrency: fromAccount.Currency,
              toCurrency: toAcc.Currency,
              needsConversion: fromAccount.Currency !== toAcc.Currency,
            });

            const transferId = generateTransferId();

            const { sourceCategoryId, destinationCategoryId } = resolveTransferCategoryIds({
              sourceOnBudget: isAccountOnBudget(fromAccount),
              destinationOnBudget: isAccountOnBudget(toAcc),
              selectedCategoryId,
              transfersCategoryId: categories.find((c) => c.Name === 'Transfers')?.ID ?? null,
            });

            await onAddTransfer({
              date: form.transactionDate,
              time: form.transactionTime,
              transferId,
              memo: transferMemo,
              labelId,
              cleared,
              source: {
                categoryId: sourceCategoryId,
                payee: sourcePayee ?? '',
                amount: amt,
                accountId: parseInt(form.selectedFromAccount),
                exchangeRateOverride: sourceRateOverride,
              },
              destination: {
                categoryId: destinationCategoryId,
                payee: destinationPayee ?? '',
                amount: inflowAmount,
                accountId: parseInt(form.selectedToAccount),
                exchangeRateOverride: destinationRateOverride,
              },
              keepDialogOpen: addAnother,
            });

            form.persistLastUsed('transfer', {
              payee: transferInvolvesOffBudget ? form.payee : '',
              accountId: form.selectedFromAccount,
              labelId,
            });

            if (addAnother) {
              reportSavedAnother();
              resetFormFields();
            }
            toast.success(t`Transfer added`, { description: t`Transfer created successfully.` });
          } finally {
            form.setCalculatingTransfer(false);
          }
        }
        return;
      }

      // Non-transfer transactions
      if (!isSplit) {
        // A typed budget-currency amount pins the account-to-budget rate.
        const budgetRateOverride =
          needsBudgetConversion &&
          receivedAmount &&
          receivedAmount > 0 &&
          selectedAccount &&
          form.amount
            ? calculateImpliedTransferRate({
                sourceAmount: form.amount,
                receivedAmount,
                sourceCurrency: selectedAccount.Currency,
                destinationCurrency: selectedBudget?.DisplayCurrency ?? selectedAccount.Currency,
              })
            : null;
        if (
          budgetRateOverride === null &&
          !canUseCurrencyApi &&
          selectedAccount &&
          selectedBudget
        ) {
          const budgetCurrency = selectedBudget.DisplayCurrency;
          if (budgetCurrency && selectedAccount.Currency !== budgetCurrency) {
            const d = getCurrentDate(form.transactionDate);
            const localOrManual = await getLocalOrManualRate(
              selectedAccount.Currency,
              budgetCurrency,
              d,
              selectedBudget.ID
            );
            if (!localOrManual) {
              form.setPendingRatePair({ from: selectedAccount.Currency, to: budgetCurrency });
              form.setPendingAdd({
                date: form.transactionDate,
                time: form.transactionTime,
                categoryId: finalCategoryId,
                memo: form.memo,
                payee: form.payee,
                labelId,
                outflow,
                inflow,
                accountId: parseInt(form.selectedFromAccount),
                transferId: null,
                cleared: savedCleared,
              });
              form.setShowRatePrompt(true);
              return;
            }
          }
        }

        const transactionId = await onAddTransaction(
          form.transactionDate,
          finalCategoryId,
          form.memo,
          form.payee,
          outflow,
          inflow,
          parseInt(form.selectedFromAccount),
          labelId,
          null,
          addAnother,
          budgetRateOverride,
          undefined,
          form.transactionTime,
          savedCleared
        );

        logAutofillApplications(transactionId, autofillAppliedSuggestions);

        form.persistLastUsed(form.transactionType, {
          category: !form.isTransfer ? form.selectedCategory : undefined,
          categoryId: selectedCategoryId ?? undefined,
          payee: form.payee,
          accountId: form.selectedFromAccount,
          labelId,
        });

        if (addAnother) {
          reportSavedAnother();
          resetFormFields();
        }
        toast.success(t`Transaction added`, { description: t`Transaction saved successfully.` });
        return;
      }

      // Split-mode
      const prepared = prepareSplitLines();
      if (!prepared) return;
      const accountId = parseInt(form.selectedFromAccount);

      try {
        // Parent and lines are one op: stored together or not at all. Keep
        // the dialog open until it is done.
        const transactionId = await onAddTransaction(
          form.transactionDate,
          finalCategoryId,
          form.memo,
          form.payee,
          outflow,
          inflow,
          accountId,
          labelId,
          null,
          true,
          null,
          prepared,
          form.transactionTime,
          savedCleared
        );

        // Log autofill rule applications (if any were applied before split mode)
        logAutofillApplications(transactionId, autofillAppliedSuggestions);

        form.persistLastUsed(form.transactionType, {
          payee: form.payee,
          category: !form.isTransfer && form.selectedCategory ? form.selectedCategory : undefined,
          categoryId: selectedCategoryId ?? undefined,
          accountId: form.selectedFromAccount,
          labelId,
        });

        if (addAnother) {
          reportSavedAnother();
          resetFormFields();
        } else {
          onCancel();
        }
        toast.success(t`Transaction with splits added`, {
          description: t`Transaction saved successfully.`,
        });
      } catch (e) {
        console.error('Failed to save splits', e);
        toast.error(t`Failed to save split transaction`, {
          description: e instanceof Error ? e.message : t`Please try again.`,
        });
      }
    },
    [
      t,
      form,
      isSplit,
      splitLines,
      needsBudgetConversion,
      accounts,
      categories,
      selectedBudget,
      selectedAccount,
      canUseCurrencyApi,
      prepareSplitLines,
      onAddTransaction,
      onAddTransfer,
      resetFormFields,
      logAutofillApplications,
      autofillAppliedSuggestions,
      payeeCategorySource,
      labels,
      labelsLoaded,
      transferInvolvesOffBudget,
      receivedAmount,
      cleared,
      savedCleared,
      onCancel,
      onInvalidField,
      onSavedAnother,
    ]
  );

  const toggleSplit = React.useCallback(() => {
    setIsSplit((v) => !v);
  }, []);

  return {
    // Base form state and actions
    form: {
      ...form,
      cleared,
      canSubmit: form.canSubmit && (form.selectedLabelId === null || labelsLoaded),
    },

    // Split state
    isSplit,
    setIsSplit,
    splitLines,
    setSplitLines,
    toggleSplit,
    prepareSplitLines,

    // Data
    categories,
    categoriesLoading,
    accounts,
    accountsLoading,

    // Derived state
    selectedAccount,
    toAccount,
    currencyCode,
    needsCurrencyConversion,
    transferInvolvesOffBudget,
    splitNet,
    parentSigned,
    remaining,
    canUseCurrencyApi,
    selectedBudget,
    globalLocalizer,
    splitLocalizer,
    resolvedRate,
    receivedAmount,
    setReceivedAmount,
    needsBudgetConversion,
    conversionTargetCurrency,

    // Autofill
    autofillAppliedFields,
    payeeCategoryApplied,
    payeeCategorySource,

    // Actions
    handleSubmit,
    resetFormFields,
    onCancel,
  };
}

export type UseAddTransactionFormReturn = ReturnType<typeof useAddTransactionForm>;
