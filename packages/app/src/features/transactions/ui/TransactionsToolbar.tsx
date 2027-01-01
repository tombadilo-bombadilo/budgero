import { Trans, useLingui } from '@lingui/react/macro';
import React from 'react';
import { Button } from '@shared/ui/button';
import { cn } from '@shared/lib/utils';
import { getKeyboardShortcutLabels } from '@shared/lib/keyboard-shortcuts';
import {
  UNCATEGORIZED_FILTER_KEY,
  UNCLEARED_FILTER_KEY,
} from '@features/transactions/api/useQuickFilterShortcuts';
import { DialogTrigger } from '@shared/ui/dialog';
import { Popover, PopoverContent, PopoverTrigger } from '@shared/ui/popover';
import { Input } from '@shared/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@shared/ui/select';
import {
  PlusCircle,
  Plus,
  Search,
  Filter,
  SlidersHorizontal,
  Check,
  ChevronsDownUp,
  ChevronsUpDown,
  Tag,
  Folder,
  Store,
  Wallet,
} from 'lucide-react';
import { CountryFlag } from '@shared/ui/country-flag';
import { CryptoIcon } from '@entities/currency/ui/CryptoIcon';
import { isCryptoCurrency } from '@budgero/core/browser';
import { SearchActiveFilters } from '@features/transactions/ui/SearchActiveFilters';
import { SearchHelpPopover } from '@features/transactions/ui/SearchHelpPopover';
import { SavedSearchesBar } from '@features/transactions/ui/SavedSearchesBar';
import { currencies } from '@features/currencies/model/currency-data';
import type {
  ParsedSearchQuery,
  MatchedToken,
  SearchSuggestion,
  SearchSuggestionKind,
} from '@shared/lib/search-query-parser';
import type { Account, Budget } from '@budgero/core/browser';
import type { TransactionTableColumns } from '@features/transactions/lib/table-columns';
import { TransactionColumnsMenu } from '@features/transactions/ui/TransactionColumnsMenu';

// Currency → flag country code, derived from the canonical currency list.
const currencyCountryMap: Record<string, string> = Object.fromEntries(
  currencies.map((currency) => [currency.value, currency.countryCode])
);

function CurrencyFlagLabel({ currency }: { currency: string | undefined }) {
  const countryCode = currency ? currencyCountryMap[currency] : null;
  if (countryCode) {
    return <CountryFlag countryCode={countryCode} svg style={{ width: '1em', height: '1em' }} />;
  }
  if (currency && isCryptoCurrency(currency)) {
    return <CryptoIcon code={currency} className="h-[1.1em] w-[1.1em]" />;
  }
  // Fallback to currency code if no flag mapping
  return <span className="font-mono text-xs">{currency || '?'}</span>;
}

const SUGGESTION_ICONS: Record<SearchSuggestionKind, typeof Tag> = {
  category: Folder,
  label: Tag,
  payee: Store,
  account: Wallet,
};

const PAGE_SIZE_OPTIONS = [10, 20, 50, 100] as const;

interface TransactionsToolbarProps {
  headerActions?: React.ReactNode;
  /** Hide the desktop top row (Reconcile + Add Transaction) when the page header card hosts them. */
  hideDesktopActionsRow?: boolean;
  addTransactionPending: boolean;
  /** Set when inline entry is on: the button opens the register's inline row. */
  onInlineAdd?: () => void;
  // Search
  searchQuery: string;
  setSearchQuery: (value: string, caret?: number) => void;
  /** Caret position in the search box (suggestions follow the term at the caret). */
  setCaret: (caret: number) => void;
  setIsSearchFocused: (value: boolean) => void;
  suggestions: SearchSuggestion[];
  /** The term being typed starts with "-": a picked name is excluded. */
  suggestionsNegated: boolean;
  highlightedIndex: number;
  setHighlightedIndex: React.Dispatch<React.SetStateAction<number>>;
  /** Inserts a picked suggestion; returns the caret position after it. */
  handleSelectSuggestion: (suggestion: SearchSuggestion) => number | null;
  parsedQuery: ParsedSearchQuery;
  handleRemoveToken: (token: MatchedToken) => void;
  handleClearAll: () => void;
  /** Formatter of the currency the table shows (amount chips). */
  amountFormatter: Intl.NumberFormat;
  // Currency display
  forceBudgetCurrency: boolean;
  selectedBudget: Budget | null;
  selectedAccount: Account | null;
  transactionCurrencyDisplay: 'budget' | 'account';
  storeCurrencyDisplay: 'budget' | 'account';
  setTransactionCurrencyDisplay: (value: 'budget' | 'account') => void;
  currencyLabel: string;
  // Balance column toggle
  isMobile: boolean;
  showBalanceColumn: boolean;
  handleToggleBalanceColumn: () => void;
  showLabelColumn: boolean;
  handleToggleLabelColumn: () => void;
  /** Desktop column options (Memo, Payee, memo wrapping). */
  tableColumns: TransactionTableColumns;
  onTableColumnsChange: (patch: Partial<TransactionTableColumns>) => void;
  /** Desktop split expand/collapse all toggle (rendered beside Columns). */
  hasSplitRows?: boolean;
  allSplitsExpanded?: boolean;
  onToggleAllSplits?: () => void;
  // Page size
  pageSize: number;
  handlePageSizeChange: (value: string) => void;
  /** Mobile only: the "Sort by" control (desktop sorts from the column headers). */
  mobileSortControl?: React.ReactNode;
  // Quick filters
  uncategorizedCount: number;
  showOnlyUncategorized: boolean;
  setShowOnlyUncategorized: React.Dispatch<React.SetStateAction<boolean>>;
  unclearedCount: number;
  showOnlyUncleared: boolean;
  setShowOnlyUncleared: React.Dispatch<React.SetStateAction<boolean>>;
}

export function TransactionsToolbar({
  headerActions,
  hideDesktopActionsRow = false,
  addTransactionPending,
  onInlineAdd,
  searchQuery,
  setSearchQuery,
  setCaret,
  setIsSearchFocused,
  suggestions,
  suggestionsNegated,
  highlightedIndex,
  setHighlightedIndex,
  handleSelectSuggestion,
  parsedQuery,
  handleRemoveToken,
  handleClearAll,
  amountFormatter,
  forceBudgetCurrency,
  selectedBudget,
  selectedAccount,
  transactionCurrencyDisplay,
  storeCurrencyDisplay,
  setTransactionCurrencyDisplay,
  currencyLabel,
  isMobile,
  showBalanceColumn,
  handleToggleBalanceColumn,
  showLabelColumn,
  handleToggleLabelColumn,
  tableColumns,
  onTableColumnsChange,
  hasSplitRows = false,
  allSplitsExpanded = false,
  onToggleAllSplits,
  pageSize,
  handlePageSizeChange,
  mobileSortControl,
  uncategorizedCount,
  showOnlyUncategorized,
  setShowOnlyUncategorized,
  unclearedCount,
  showOnlyUncleared,
  setShowOnlyUncleared,
}: TransactionsToolbarProps) {
  const { t } = useLingui();
  const { shift } = getKeyboardShortcutLabels();
  const searchInputRef = React.useRef<HTMLInputElement>(null);
  const suggestionKindLabel = (kind: SearchSuggestionKind) => {
    switch (kind) {
      case 'category':
        return t`Category`;
      case 'label':
        return t`Label`;
      case 'payee':
        return t`Payee`;
      case 'account':
        return t`Account`;
    }
  };

  const pickSuggestion = (suggestion: SearchSuggestion) => {
    const caret = handleSelectSuggestion(suggestion);
    if (caret === null) return;
    // Keep typing right after the inserted name.
    requestAnimationFrame(() => {
      const input = searchInputRef.current;
      if (!input) return;
      input.focus();
      input.setSelectionRange(caret, caret);
    });
  };
  const trackCaret = (input: HTMLInputElement) =>
    setCaret(input.selectionStart ?? input.value.length);

  const mobileFilterClass =
    'min-h-8 h-auto min-w-0 shrink gap-1.5 rounded-full px-2.5 py-1 text-xs whitespace-normal [overflow-wrap:anywhere] shadow-none';

  return (
    <div className={isMobile ? 'space-y-2.5 mb-3' : 'space-y-4 mb-4'}>
      {!isMobile && !hideDesktopActionsRow && (
        <div className="flex justify-between items-center gap-4">
          <div className="flex items-center gap-2">{headerActions}</div>
          {onInlineAdd ? (
            <Button variant="outline" size="sm" className="gap-2" onClick={onInlineAdd}>
              <Trans>
                <PlusCircle className="h-4 w-4" />
                Add Transaction
              </Trans>
            </Button>
          ) : (
            <DialogTrigger asChild>
              <Button
                variant="outline"
                size="sm"
                disabled={addTransactionPending}
                className="gap-2"
              >
                <Trans>
                  <PlusCircle className="h-4 w-4" />
                  Add Transaction
                </Trans>
              </Button>
            </DialogTrigger>
          )}
        </div>
      )}

      {/* Search Bar */}
      <div className="space-y-2">
        <div className="flex items-center gap-2">
          <div className="relative min-w-0 flex-1">
            <Search className="absolute left-2 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input
              ref={searchInputRef}
              placeholder={isMobile ? t`Search` : t`Search: groceries, last 30 days, outflows...`}
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value, e.target.selectionStart ?? undefined);
                setIsSearchFocused(true);
              }}
              onSelect={(e) => trackCaret(e.currentTarget)}
              onFocus={() => setIsSearchFocused(true)}
              onBlur={() => {
                // Delay to allow click on suggestion
                setTimeout(() => setIsSearchFocused(false), 150);
              }}
              onKeyDown={(e) => {
                if (suggestions.length > 0) {
                  if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    setHighlightedIndex((i) => Math.min(i + 1, suggestions.length - 1));
                  } else if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    setHighlightedIndex((i) => Math.max(i - 1, 0));
                  } else if (e.key === 'Enter' || e.key === 'Tab') {
                    const picked = suggestions[highlightedIndex];
                    if (picked) {
                      e.preventDefault();
                      pickSuggestion(picked);
                    }
                  } else if (e.key === 'Escape') {
                    setIsSearchFocused(false);
                  }
                }
              }}
              className="pl-8 pr-9"
              aria-label={t`Search transactions`}
            />
            <SearchHelpPopover onPickExample={setSearchQuery} />
            {/* Suggestions for the term being typed */}
            {suggestions.length > 0 && (
              <div
                role="listbox"
                aria-label={t`Search suggestions`}
                className="absolute top-full left-0 right-0 mt-1 z-50 bg-popover border border-border rounded-md shadow-md overflow-hidden"
              >
                <div className="px-2 py-1.5 text-xs text-muted-foreground border-b border-border">
                  {suggestionsNegated ? (
                    <Trans>Pick one to hide its transactions</Trans>
                  ) : (
                    <Trans>Pick one to show only its transactions</Trans>
                  )}
                </div>
                {suggestions.map((suggestion, index) => {
                  const Icon = SUGGESTION_ICONS[suggestion.kind];
                  return (
                    <button
                      key={`${suggestion.kind}:${suggestion.name}`}
                      type="button"
                      role="option"
                      aria-selected={index === highlightedIndex}
                      className={`w-full px-3 py-2 text-sm text-left transition-colors flex items-center gap-2 ${
                        index === highlightedIndex ? 'bg-muted' : 'hover:bg-muted/50'
                      }`}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        pickSuggestion(suggestion);
                      }}
                      onMouseEnter={() => setHighlightedIndex(index)}
                    >
                      <Icon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                      <span className="truncate">{suggestion.name}</span>
                      <span className="ml-auto shrink-0 text-xs text-muted-foreground">
                        {suggestionKindLabel(suggestion.kind)}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
          {isMobile && (
            <Popover>
              <PopoverTrigger asChild>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-9 gap-1.5 text-xs"
                  aria-label={`${t`Currency`} · ${currencyLabel}, ${t`Sort by`}, ${t`Rows per page`}`}
                >
                  <SlidersHorizontal className="size-4" />
                  {currencyLabel}
                </Button>
              </PopoverTrigger>
              <PopoverContent
                sheetTitle={<Trans>View options</Trans>}
                align="end"
                collisionPadding={12}
                className="max-h-[var(--radix-popover-content-available-height)] w-80 max-w-[calc(100vw-1.5rem)] space-y-3 overflow-y-auto bg-popover"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="text-muted-foreground">
                    <Trans>Currency</Trans>
                  </span>
                  {forceBudgetCurrency ? (
                    <span className="flex items-center gap-1.5 font-medium">
                      <CurrencyFlagLabel currency={selectedBudget?.DisplayCurrency} />
                      {currencyLabel}
                    </span>
                  ) : (
                    <Select
                      value={transactionCurrencyDisplay}
                      onValueChange={(value) =>
                        setTransactionCurrencyDisplay(value === 'account' ? 'account' : 'budget')
                      }
                    >
                      <SelectTrigger className="w-full text-xs" aria-label={t`Currency`}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent className="bg-popover">
                        <SelectItem value="account" className="text-xs">
                          <Trans>Account Currency</Trans> · {selectedAccount?.Currency}
                        </SelectItem>
                        <SelectItem value="budget" className="text-xs">
                          <Trans>Budget Currency</Trans> · {selectedBudget?.DisplayCurrency}
                        </SelectItem>
                      </SelectContent>
                    </Select>
                  )}
                </div>
                {mobileSortControl}
                <div className="flex items-center justify-between gap-2 border-t pt-3 text-xs">
                  <span className="text-muted-foreground">
                    <Trans>Rows per page</Trans>
                  </span>
                  <Select value={String(pageSize)} onValueChange={handlePageSizeChange}>
                    <SelectTrigger className="w-20 text-xs" aria-label={t`Rows per page`}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent className="bg-popover">
                      {PAGE_SIZE_OPTIONS.map((size) => (
                        <SelectItem key={size} value={String(size)} className="text-xs">
                          {size}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </PopoverContent>
            </Popover>
          )}
          {isMobile && (
            <>
              {headerActions}
              <DialogTrigger asChild>
                <Button
                  size="icon"
                  disabled={addTransactionPending}
                  aria-label={t`Add Transaction`}
                  title={t`Add Transaction`}
                >
                  <Plus className="size-5" />
                </Button>
              </DialogTrigger>
            </>
          )}
        </div>
        <SavedSearchesBar
          budgetId={selectedBudget?.ID}
          searchQuery={searchQuery}
          onApply={(query) => setSearchQuery(query)}
        />
        {/* Active Filters Display */}
        <SearchActiveFilters
          parsed={parsedQuery}
          onRemoveToken={handleRemoveToken}
          onClearAll={handleClearAll}
          currencyFormatter={amountFormatter}
        />
      </div>

      <div className="flex items-center gap-2 flex-wrap empty:hidden">
        {!isMobile && (
          <>
            {forceBudgetCurrency ? (
              <Popover>
                <PopoverTrigger asChild>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled
                    className="flex items-center gap-1.5 text-xs"
                  >
                    <Trans>
                      <CurrencyFlagLabel currency={selectedBudget?.DisplayCurrency} />
                      Budget Currency
                    </Trans>
                  </Button>
                </PopoverTrigger>
                <PopoverContent sheet={false} className="w-64 text-sm">
                  <p>
                    <Trans>
                      When viewing transactions from all accounts, amounts are always shown in your
                      budget currency for consistency.
                    </Trans>
                  </p>
                </PopoverContent>
              </Popover>
            ) : (
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  setTransactionCurrencyDisplay(
                    storeCurrencyDisplay === 'budget' ? 'account' : 'budget'
                  )
                }
                className="flex items-center gap-1.5 text-xs"
              >
                <CurrencyFlagLabel
                  currency={
                    transactionCurrencyDisplay === 'budget'
                      ? selectedBudget?.DisplayCurrency
                      : selectedAccount?.Currency
                  }
                />
                {transactionCurrencyDisplay === 'budget' ? t`Budget Currency` : t`Account Currency`}
              </Button>
            )}
            <span className="text-xs text-muted-foreground">
              <Trans>Showing amounts in {currencyLabel}</Trans>
            </span>

            {/* Column visibility and memo wrapping - desktop only */}

            <TransactionColumnsMenu
              columns={tableColumns}
              onChange={onTableColumnsChange}
              showLabelColumn={showLabelColumn}
              onToggleLabelColumn={handleToggleLabelColumn}
              showBalanceColumn={showBalanceColumn}
              onToggleBalanceColumn={handleToggleBalanceColumn}
            />
            {hasSplitRows && onToggleAllSplits && (
              <Button
                variant="outline"
                size="sm"
                className="h-8 gap-1.5 text-xs"
                onClick={onToggleAllSplits}
              >
                {allSplitsExpanded ? (
                  <ChevronsDownUp className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <ChevronsUpDown className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                {allSplitsExpanded ? (
                  <Trans>Collapse all splits</Trans>
                ) : (
                  <Trans>Expand all splits</Trans>
                )}
              </Button>
            )}
          </>
        )}
        {/* Quick filter toggles: shown on both account and all-transactions pages
            while there is something to filter (or an active filter needs clearing) */}
        {(unclearedCount > 0 || showOnlyUncleared) && (
          <Button
            variant={showOnlyUncleared && unclearedCount > 0 ? 'default' : 'outline'}
            size="sm"
            aria-pressed={showOnlyUncleared}
            className={isMobile ? mobileFilterClass : 'ml-auto flex items-center gap-1.5 text-xs'}
            onClick={() => setShowOnlyUncleared((v) => !v)}
            title={`${showOnlyUncleared ? t`Show all transactions` : t`Show uncleared only`} (${shift(UNCLEARED_FILTER_KEY)})`}
          >
            {isMobile ? (
              <>
                {showOnlyUncleared && <Check className="size-3.5" />}
                <Trans>Uncleared</Trans>
                <span className="rounded-full bg-current/10 px-1.5 py-0.5 text-[0.6875rem] tabular-nums">
                  {unclearedCount}
                </span>
              </>
            ) : (
              <>
                <Filter className="h-4 w-4" />
                {!showOnlyUncleared
                  ? t`Uncleared (${unclearedCount})`
                  : unclearedCount > 0
                    ? t`Showing Uncleared`
                    : t`All transactions`}
              </>
            )}
          </Button>
        )}
        {(uncategorizedCount > 0 || showOnlyUncategorized) && (
          <Button
            variant={showOnlyUncategorized && uncategorizedCount > 0 ? 'default' : 'outline'}
            size="sm"
            aria-pressed={showOnlyUncategorized}
            className={
              isMobile
                ? mobileFilterClass
                : cn(
                    'flex items-center gap-1.5 text-xs',
                    !(unclearedCount > 0 || showOnlyUncleared) && 'ml-auto'
                  )
            }
            onClick={() => setShowOnlyUncategorized((v) => !v)}
            title={`${showOnlyUncategorized ? t`Show all transactions` : t`Show uncategorized only`} (${shift(UNCATEGORIZED_FILTER_KEY)})`}
          >
            {isMobile ? (
              <>
                {showOnlyUncategorized && <Check className="size-3.5" />}
                <Trans>Uncategorized</Trans>
                <span className="rounded-full bg-current/10 px-1.5 py-0.5 text-[0.6875rem] tabular-nums">
                  {uncategorizedCount}
                </span>
              </>
            ) : (
              <>
                <Filter className="h-4 w-4" />
                {!showOnlyUncategorized
                  ? t`Uncategorized (${uncategorizedCount})`
                  : uncategorizedCount > 0
                    ? t`Showing Uncategorized`
                    : t`All transactions`}
              </>
            )}
          </Button>
        )}
      </div>
    </div>
  );
}
