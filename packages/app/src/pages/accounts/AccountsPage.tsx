import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { buildCurrencyLocalizer, useUiStore } from '@shared/store/useUiStore';
import { useAccounts } from '@entities/account/api/useAccounts';
import { useNetWorthHistory } from '@entities/account/api/useNetWorthHistory';
import {
  useMonthlyAssetHistory,
  type MonthlyAssetPoint,
} from '@entities/account/api/useMonthlyAssetHistory';
import { Skeleton } from '@shared/ui/skeleton';
import {
  AlertCircle,
  Archive as ArchiveIcon,
  ChevronRight,
  Plus,
  Search,
  Wallet,
} from 'lucide-react';
import { Input } from '@shared/ui/input';
import { AddAccountDialog } from '@features/account-management/ui/AddAccountDialog';
import { DevSeedAccountsButton } from '@features/account-management/ui/DevSeedAccountsButton';
import { DevSeedTransactionsButton } from '@features/account-management/ui/DevSeedTransactionsButton';
import { DevSimulateRateMoveButton } from '@features/account-management/ui/DevSimulateRateMoveButton';
import { Button } from '@shared/ui/button';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { cn } from '@shared/lib/utils';
import { PeriodTabs } from '@shared/ui/PeriodTabs';
import { DateRange } from 'react-day-picker';
import { differenceInMonths, differenceInDays } from 'date-fns';
import { useUncategorizedTransactions } from '@entities/transaction/api/useUncategorizedTransactions';
import { formatMaskedMilli } from '@shared/lib/privacy/mask-numbers';
import { sumLiabilityBalances } from '@entities/account/lib/liability-balance';
import { isLiabilityType } from '@entities/account/model/accountTypes';
import {
  AccountGroupSection,
  AssetLiabilityHistoryChart,
  BreakdownSection,
  NetWorthCard,
} from './components';
import { useFutureBalanceAdjustments } from './hooks/useFutureBalanceAdjustments';

/** Number format used when the budget has none (same default as the register rows). */
const DEFAULT_NUMBER_FORMAT = '$1,096.56';

const CHART_COLORS = {
  cash: 'var(--color-chart-1)',
  credit: 'var(--color-chart-2)',
  investments: 'var(--color-account-investment)',
  crypto: 'var(--color-chart-3)',
  retirement: 'var(--color-account-retirement)',
  loans: 'var(--color-chart-4)',
  realEstate: 'var(--color-account-real-estate)',
  otherAssets: 'var(--color-account-other-asset)',
} as const;

export default function AccountsPage() {
  const { t } = useLingui();

  const selectedBudget = useUiStore((s) => s.selectedBudget);
  const globalLocalizer = useUiStore((s) => s.globalLocalizer);
  const privacyMaskNumbers = useUiStore((s) => s.privacyMaskNumbers);
  const budgetId = selectedBudget?.ID || 0;

  const [dateRange, setDateRange] = useState<DateRange | undefined>();
  const [activeTab, setActiveTab] = useState('summary');
  const [openSections, setOpenSections] = useState<Record<string, boolean>>({
    cash: true,
    credit: true,
    investments: true,
    crypto: true,
    retirement: true,
    loans: true,
    realEstate: true,
    otherAssets: true,
  });

  const periodMonths = useMemo(() => {
    if (!dateRange?.from || !dateRange?.to) return 1;
    const months = differenceInMonths(dateRange.to, dateRange.from);
    const days = differenceInDays(dateRange.to, dateRange.from);
    if (months === 0) {
      return Math.max(0.25, days / 30);
    }
    return Math.max(1, months);
  }, [dateRange]);

  const periodLabel = useMemo(() => {
    if (!dateRange?.from || !dateRange?.to) return t`1 month`;
    const months = differenceInMonths(dateRange.to, dateRange.from);
    const days = differenceInDays(dateRange.to, dateRange.from);
    if (days <= 7) return t`1 week`;
    if (months < 1) return plural(days, { one: '# day', other: '# days' });
    if (months === 1) return t`1 month`;
    if (months === 3) return t`3 months`;
    if (months >= 12) return t`Year to date`;
    return plural(months, { one: '# month', other: '# months' });
  }, [dateRange, t]);

  const numberFormat = selectedBudget?.NumberFormat ?? '';
  // One localizer per currency, rebuilt when the budget's number format changes.
  const localizerFor = useMemo(() => {
    const cache = new Map<string, Intl.NumberFormat | null>();
    return (currency: string) => {
      if (!cache.has(currency)) {
        cache.set(
          currency,
          buildCurrencyLocalizer(currency, numberFormat) ??
            buildCurrencyLocalizer(currency, DEFAULT_NUMBER_FORMAT)
        );
      }
      return cache.get(currency) ?? null;
    };
  }, [numberFormat]);

  const { data: allAccountsData = [], isLoading } = useAccounts(budgetId);
  const [showArchived, setShowArchived] = useState(false);
  const [accountQuery, setAccountQuery] = useState('');
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const handledFocusKeyRef = useRef<string | null>(null);
  const location = useLocation();
  const shouldFocusSearch = Boolean(
    (location.state as { focusSearch?: boolean } | null)?.focusSearch
  );

  useEffect(() => {
    if (!shouldFocusSearch || isLoading) return;
    if (handledFocusKeyRef.current === location.key) return;
    const input = searchInputRef.current;
    if (!input) return;
    handledFocusKeyRef.current = location.key;
    // Wait a frame so any closing nav dropdown finishes releasing focus/scroll first.
    const frame = window.requestAnimationFrame(() => {
      input.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
      input.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [shouldFocusSearch, isLoading, location.key]);
  // Exclude archived accounts from the main groups/net worth calculations; the user
  // opted them out of the active picture. They are still reachable via the toggle below.
  const accountsData = useMemo(() => allAccountsData.filter((a) => !a.Archived), [allAccountsData]);
  const archivedAccountsData = useMemo(
    () => allAccountsData.filter((a) => a.Archived),
    [allAccountsData]
  );
  const { data: netWorthChartData = [] } = useNetWorthHistory(budgetId, periodMonths);
  const { data: monthlyAssetHistory = [] } = useMonthlyAssetHistory(budgetId, 24);
  const { data: uncategorizedData } = useUncategorizedTransactions(budgetId);
  const futureAdjustments = useFutureBalanceAdjustments(budgetId, accountsData);

  const accounts = useMemo(() => {
    if (accountsData.length === 0) return [];

    return accountsData.map((account) => {
      const adjustment = futureAdjustments[account.ID] || { original: 0, converted: 0 };
      const adjustedBalance = (account.BalanceNative ?? 0) - adjustment.original;
      const hasConverted =
        account.BalanceConverted !== undefined && account.BalanceConverted !== null;
      const baseConverted = hasConverted
        ? (account.BalanceConverted ?? 0) - adjustment.converted
        : adjustedBalance;

      return {
        ...account,
        Balance: adjustedBalance,
        BalanceConverted: hasConverted ? baseConverted : account.BalanceConverted,
      };
    });
  }, [accountsData, futureAdjustments]);

  const toggleSection = (section: string) => {
    setOpenSections((prev) => ({ ...prev, [section]: !prev[section] }));
  };

  const { netWorth, totalAssets, totalLiabilities, accountGroups, netWorthChange, groupTrends } =
    useMemo(() => {
      const assets = accounts.filter((a) => !isLiabilityType(a.Type));
      const liabilities = accounts.filter((a) => isLiabilityType(a.Type));

      const { owed: liabilitiesTotal, credit: overpaid } = sumLiabilityBalances(
        liabilities.map((a) => a.BalanceConverted ?? a.BalanceNative ?? 0)
      );
      const assetsTotal = assets.reduce(
        (sum, a) => sum + (a.BalanceConverted ?? a.BalanceNative ?? 0),
        overpaid
      );
      const netWorth = assetsTotal - liabilitiesTotal;

      let realChange = 0;
      if (netWorthChartData.length >= 2) {
        const firstValue = netWorthChartData[0].netWorth;
        const lastValue = netWorthChartData[netWorthChartData.length - 1].netWorth;
        realChange = lastValue - firstValue;
      }

      const groups = {
        cash: accounts.filter((a) => ['Checking', 'Savings', 'Cash'].includes(a.Type || '')),
        credit: accounts.filter((a) => a.Type === 'Credit'),
        loans: accounts.filter((a) => ['Loan', 'Mortgage'].includes(a.Type || '')),
        realEstate: accounts.filter((a) => a.Type === 'Real Estate'),
        otherAssets: accounts.filter((a) => a.Type === 'Other Asset'),
        investments: accounts.filter((a) => a.Type === 'Investment'),
        crypto: accounts.filter((a) => a.Type === 'Crypto'),
        retirement: accounts.filter((a) => a.Type === 'Retirement'),
      };

      // Group change from the group's own daily values (first vs last day of
      // the chart), not a share of the total.
      const calculateGroupTrend = (groupAccounts: typeof accounts) => {
        if (groupAccounts.length === 0 || netWorthChartData.length < 2) {
          return { change: 0, percentage: 0 };
        }
        const types = new Set(groupAccounts.map((a) => a.Type || ''));
        const groupValue = (point: (typeof netWorthChartData)[number]) =>
          [...types].reduce((sum, type) => sum + (point.byType?.[type] ?? 0), 0);
        const startValue = groupValue(netWorthChartData[0]);
        const endValue = groupValue(netWorthChartData[netWorthChartData.length - 1]);
        const change = endValue - startValue;
        const percentage = startValue !== 0 ? (change / Math.abs(startValue)) * 100 : 0;
        return { change, percentage: Math.round(percentage * 10) / 10 };
      };

      const trends = {
        cash: calculateGroupTrend(groups.cash),
        credit: calculateGroupTrend(groups.credit),
        loans: calculateGroupTrend(groups.loans),
        realEstate: calculateGroupTrend(groups.realEstate),
        otherAssets: calculateGroupTrend(groups.otherAssets),
        investments: calculateGroupTrend(groups.investments),
        crypto: calculateGroupTrend(groups.crypto),
        retirement: calculateGroupTrend(groups.retirement),
      };

      return {
        netWorth,
        totalAssets: assetsTotal,
        totalLiabilities: liabilitiesTotal,
        accountGroups: groups,
        netWorthChange: realChange,
        groupTrends: trends,
      };
    }, [accounts, netWorthChartData]);

  // Account name search. Net-worth totals stay based on the full set; only the
  // rendered group lists are filtered so typing doesn't make balances jump around.
  const trimmedQuery = accountQuery.trim().toLowerCase();
  const isSearching = trimmedQuery.length > 0;
  const matchesQuery = useCallback(
    (a: { Name?: string }) => (a.Name || '').toLowerCase().includes(trimmedQuery),
    [trimmedQuery]
  );
  const filteredGroups = useMemo(() => {
    if (!isSearching) return accountGroups;
    return {
      cash: accountGroups.cash.filter(matchesQuery),
      credit: accountGroups.credit.filter(matchesQuery),
      loans: accountGroups.loans.filter(matchesQuery),
      realEstate: accountGroups.realEstate.filter(matchesQuery),
      otherAssets: accountGroups.otherAssets.filter(matchesQuery),
      investments: accountGroups.investments.filter(matchesQuery),
      crypto: accountGroups.crypto.filter(matchesQuery),
      retirement: accountGroups.retirement.filter(matchesQuery),
    };
  }, [accountGroups, isSearching, matchesQuery]);
  const visibleArchived = isSearching
    ? archivedAccountsData.filter(matchesQuery)
    : archivedAccountsData;
  const noMatches =
    isSearching &&
    Object.values(filteredGroups).every((list) => list.length === 0) &&
    visibleArchived.length === 0;

  // Milli-in: every balance/total on this page is an integer milliunit amount.
  const formatCurrency = (value: number) =>
    formatMaskedMilli(globalLocalizer, value, privacyMaskNumbers);
  // Foreign-currency accounts show their own balance in their currency's
  // format (the localizer the register uses for the account currency).
  const formatInCurrency = (currency: string, value: number) => {
    const localizer = localizerFor(currency);
    return localizer
      ? formatMaskedMilli(localizer, value, privacyMaskNumbers)
      : formatCurrency(value);
  };
  const currencyProps = {
    budgetCurrency: selectedBudget?.DisplayCurrency,
    formatInCurrency,
  };

  if (isLoading) {
    return (
      <div className="p-6">
        <div className="flex items-center justify-between mb-6">
          <Skeleton className="h-8 w-48" />
          <div className="flex items-center gap-3">
            <Skeleton className="h-10 w-24" />
            <Skeleton className="h-10 w-32" />
          </div>
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2 space-y-6">
            <Skeleton className="h-64" />
            <Skeleton className="h-96" />
          </div>
          <div className="space-y-4">
            <Skeleton className="h-64" />
          </div>
        </div>
      </div>
    );
  }

  const groupSectionProps = {
    periodLabel,
    periodMonths,
    ...currencyProps,
    formatCurrency,
  };

  return (
    <div className="flex-1 bg-muted/30 px-3 py-3 page-bottom space-y-3 sm:bg-background md:px-6 md:pt-4 md:space-y-4">
      {/* Header — matches transaction pages */}
      <div className="flex items-center justify-between gap-2 md:gap-4">
        <div className="flex min-w-0 items-center gap-2.5 md:gap-3">
          <div className="grid size-9 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary md:size-10">
            <Wallet className="size-4 md:size-5" />
          </div>
          <div className="min-w-0">
            <h1 className="truncate text-base font-semibold tracking-tight text-foreground md:text-lg">
              <Trans>Accounts</Trans>
            </h1>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {uncategorizedData && uncategorizedData.total > 0 && (
            <Link
              to="/accounts/all?filter=uncategorized"
              className="flex shrink-0 items-center gap-1.5 rounded-lg bg-destructive/10 px-2.5 py-1.5 text-destructive transition-colors hover:bg-destructive/15 active:scale-[0.98]"
            >
              <AlertCircle className="size-3.5 shrink-0" />
              <span className="whitespace-nowrap text-xs font-medium tabular-nums">
                <Trans>{uncategorizedData.total} uncategorized</Trans>
              </span>
              <ChevronRight className="size-3 shrink-0 opacity-70" />
            </Link>
          )}
          {import.meta.env.DEV && (
            <div className="hidden items-center gap-2 md:flex">
              <DevSeedAccountsButton />
              <DevSeedTransactionsButton />
              <DevSimulateRateMoveButton />
            </div>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 md:gap-4 xl:grid-cols-3">
        {/* Main Content */}
        <div className="space-y-3 md:space-y-4 xl:col-span-2">
          {/* Net Worth Summary */}
          <NetWorthCard
            netWorth={netWorth}
            netWorthChange={netWorthChange}
            totalAssets={totalAssets}
            totalLiabilities={totalLiabilities}
            periodLabel={periodLabel}
            periodSlot={<PeriodTabs value={dateRange} onChange={setDateRange} defaultPeriod="1M" />}
            chartData={netWorthChartData}
            formatCurrency={formatCurrency}
          />

          {/* Search, archived filter & add account strip — mirrors transaction toolbar */}
          <div className="flex items-center gap-2">
            <div className="relative flex-1 min-w-0">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                ref={searchInputRef}
                value={accountQuery}
                onChange={(e) => setAccountQuery(e.target.value)}
                placeholder={t`Search accounts…`}
                className="h-9 rounded-lg border-border/60 bg-card pl-9 text-sm"
                aria-label={t`Search accounts`}
              />
            </div>
            {archivedAccountsData.length > 0 && (
              <Button
                variant={showArchived ? 'secondary' : 'outline'}
                size="sm"
                onClick={() => setShowArchived((v) => !v)}
                aria-label={showArchived ? t`Hide Archived` : t`Show Archived`}
                title={showArchived ? t`Hide Archived` : t`Show Archived`}
                className="h-9 shrink-0 gap-1.5 rounded-lg border-border/60 bg-card text-xs"
              >
                <ArchiveIcon className="size-3.5" />
                <span className="hidden sm:inline">
                  {showArchived ? t`Hide Archived` : t`Show Archived`}
                </span>
                <span className="tabular-nums text-muted-foreground">
                  ({archivedAccountsData.length})
                </span>
              </Button>
            )}
            <AddAccountDialog
              renderTrigger={(open) => (
                <Button
                  type="button"
                  size="sm"
                  onClick={open}
                  aria-label={t`New Account`}
                  title={t`New Account`}
                  data-testid="add-account-trigger"
                  className="size-9 shrink-0 rounded-lg p-0 sm:w-auto sm:gap-1.5 sm:px-3"
                >
                  <Plus className="size-4" />
                  <span className="hidden sm:inline">
                    <Trans>New Account</Trans>
                  </span>
                </Button>
              )}
            />
          </div>

          {/* Account Groups */}
          <div className="space-y-3">
            <AccountGroupSection
              title={t`Cash`}
              accounts={filteredGroups.cash}
              isOpen={isSearching || openSections.cash}
              onToggle={() => toggleSection('cash')}
              trend={groupTrends.cash}
              chartColor={CHART_COLORS.cash}
              {...groupSectionProps}
            />

            <AccountGroupSection
              title={t`Credit Cards`}
              accounts={filteredGroups.credit}
              isOpen={isSearching || openSections.credit}
              onToggle={() => toggleSection('credit')}
              trend={groupTrends.credit}
              chartColor={CHART_COLORS.credit}
              isLiability
              {...groupSectionProps}
            />

            <AccountGroupSection
              title={t`Investments`}
              accounts={filteredGroups.investments}
              isOpen={isSearching || openSections.investments}
              onToggle={() => toggleSection('investments')}
              trend={groupTrends.investments}
              chartColor={CHART_COLORS.investments}
              {...groupSectionProps}
            />

            <AccountGroupSection
              title={t`Crypto`}
              accounts={filteredGroups.crypto}
              isOpen={isSearching || openSections.crypto}
              onToggle={() => toggleSection('crypto')}
              trend={groupTrends.crypto}
              chartColor={CHART_COLORS.crypto}
              {...groupSectionProps}
            />

            <AccountGroupSection
              title={t`Retirement`}
              accounts={filteredGroups.retirement}
              isOpen={isSearching || openSections.retirement}
              onToggle={() => toggleSection('retirement')}
              trend={groupTrends.retirement}
              chartColor={CHART_COLORS.retirement}
              {...groupSectionProps}
            />

            <AccountGroupSection
              title={t`Loans & Mortgages`}
              accounts={filteredGroups.loans}
              isOpen={isSearching || openSections.loans}
              onToggle={() => toggleSection('loans')}
              trend={groupTrends.loans}
              chartColor={CHART_COLORS.loans}
              isLiability
              {...groupSectionProps}
            />

            <AccountGroupSection
              title={t`Real Estate`}
              accounts={filteredGroups.realEstate}
              isOpen={isSearching || openSections.realEstate}
              onToggle={() => toggleSection('realEstate')}
              trend={groupTrends.realEstate}
              chartColor={CHART_COLORS.realEstate}
              {...groupSectionProps}
            />

            <AccountGroupSection
              title={t`Other Assets`}
              accounts={filteredGroups.otherAssets}
              isOpen={isSearching || openSections.otherAssets}
              onToggle={() => toggleSection('otherAssets')}
              trend={groupTrends.otherAssets}
              chartColor={CHART_COLORS.otherAssets}
              {...groupSectionProps}
            />

            {showArchived && visibleArchived.length > 0 && (
              <AccountGroupSection
                title={t`Archived`}
                accounts={visibleArchived}
                isOpen={isSearching || (openSections.archived ?? true)}
                onToggle={() => toggleSection('archived')}
                trend={{ change: 0, percentage: 0 }}
                chartColor={CHART_COLORS.otherAssets}
                {...groupSectionProps}
              />
            )}

            {noMatches && (
              <section className="overflow-hidden rounded-xl border border-border/60 bg-card px-4 py-8 text-center text-sm text-muted-foreground">
                <Trans>No accounts match “{accountQuery.trim()}”.</Trans>
              </section>
            )}
          </div>
        </div>

        {/* Right Sidebar */}
        <div className="space-y-3 md:space-y-4">
          <section className="overflow-hidden rounded-xl border border-border/60 bg-card">
            <div className="border-b border-border/50 bg-primary/[0.055] px-3 py-2">
              {/* Custom Styled Tabs */}
              <div className="flex flex-wrap items-center rounded-lg border border-border/50 bg-background/70 p-0.5">
                {[
                  { id: 'summary', label: t`Summary` },
                  { id: 'totals', label: t`Totals` },
                  { id: 'percent', label: t`Percent` },
                  { id: 'history', label: t`History` },
                ].map(({ id: tab, label }) => (
                  <button
                    key={tab}
                    onClick={() => setActiveTab(tab)}
                    className={cn(
                      'flex-1 rounded-md px-2 py-1.5 text-xs font-medium transition-all duration-200 sm:px-3',
                      activeTab === tab
                        ? 'bg-card text-foreground shadow-sm'
                        : 'text-muted-foreground hover:bg-card/50 hover:text-foreground'
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            <div className="p-3 sm:p-4">
              <SidebarContent
                activeTab={activeTab}
                totalAssets={totalAssets}
                totalLiabilities={totalLiabilities}
                netWorth={netWorth}
                accountGroups={accountGroups}
                formatCurrency={formatCurrency}
                monthlyAssetHistory={monthlyAssetHistory}
              />
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}

interface SidebarContentProps {
  activeTab: string;
  totalAssets: number;
  totalLiabilities: number;
  netWorth: number;
  accountGroups: {
    cash: { BalanceConverted?: number; Balance?: number }[];
    credit: { BalanceConverted?: number; Balance?: number }[];
    loans: { BalanceConverted?: number; Balance?: number }[];
    realEstate: { BalanceConverted?: number; Balance?: number }[];
    otherAssets: { BalanceConverted?: number; Balance?: number }[];
    investments: { BalanceConverted?: number; Balance?: number }[];
    crypto: { BalanceConverted?: number; Balance?: number }[];
    retirement: { BalanceConverted?: number; Balance?: number }[];
  };
  formatCurrency: (value: number) => string;
  monthlyAssetHistory: MonthlyAssetPoint[];
}

function SidebarContent({
  activeTab,
  totalAssets,
  totalLiabilities,
  netWorth,
  accountGroups,
  formatCurrency,
  monthlyAssetHistory,
}: SidebarContentProps) {
  const { t } = useLingui();

  const getGroupTotal = (group: { BalanceConverted?: number; Balance?: number }[]) =>
    group.reduce((sum, acc) => sum + (acc.BalanceConverted ?? acc.Balance ?? 0), 0);
  const getLiabilityTotals = (group: { BalanceConverted?: number; Balance?: number }[]) =>
    sumLiabilityBalances(group.map((acc) => acc.BalanceConverted ?? acc.Balance ?? 0));

  const cashTotal = getGroupTotal(accountGroups.cash);
  const investmentsTotal = getGroupTotal(accountGroups.investments);
  const cryptoTotal = getGroupTotal(accountGroups.crypto);
  const retirementTotal = getGroupTotal(accountGroups.retirement);
  const realEstateTotal = getGroupTotal(accountGroups.realEstate);
  const otherAssetsTotal = getGroupTotal(accountGroups.otherAssets);
  const loans = getLiabilityTotals(accountGroups.loans);
  const creditCards = getLiabilityTotals(accountGroups.credit);

  const showPercent = activeTab === 'percent';
  const showNetWorth = activeTab === 'totals';

  const formatValue = (value: number, total: number) => {
    if (showPercent) {
      return total > 0 ? `${((value / total) * 100).toFixed(1)}%` : '0%';
    }
    return formatCurrency(value);
  };

  const assetCategories = [
    {
      label: t`Investments`,
      color: '#22d3ee',
      value: investmentsTotal,
      show: accountGroups.investments.length > 0,
    },
    {
      label: t`Crypto`,
      color: '#f7931a',
      value: cryptoTotal,
      show: accountGroups.crypto.length > 0,
    },
    {
      label: t`Retirement`,
      color: '#f59e0b',
      value: retirementTotal,
      show: accountGroups.retirement.length > 0,
    },
    {
      label: t`Real Estate`,
      color: '#a855f7',
      value: realEstateTotal,
      show: accountGroups.realEstate.length > 0,
    },
    {
      label: t`Other Assets`,
      color: '#64748b',
      value: otherAssetsTotal,
      show: accountGroups.otherAssets.length > 0,
    },
    { label: t`Cash`, color: '#06b6d4', value: cashTotal, show: true },
    // Overpaid cards and loans: what the bank owes you is an asset.
    { label: t`Loans`, color: '#eab308', value: loans.credit, show: loans.credit > 0 },
    {
      label: t`Credit Cards`,
      color: '#ef4444',
      value: creditCards.credit,
      show: creditCards.credit > 0,
    },
  ].filter((c) => c.show);

  const liabilityCategories = [
    { label: t`Loans`, color: '#eab308', value: loans.owed, show: accountGroups.loans.length > 0 },
    {
      label: t`Credit Cards`,
      color: '#ef4444',
      value: creditCards.owed,
      show: accountGroups.credit.length > 0,
    },
  ].filter((c) => c.show);

  if (activeTab === 'history') {
    return (
      <AssetLiabilityHistoryChart
        monthlyAssetHistory={monthlyAssetHistory}
        netWorth={netWorth}
        formatCurrency={formatCurrency}
      />
    );
  }

  return (
    <div className="space-y-4 sm:space-y-6">
      {showNetWorth && (
        <div>
          <div className="flex items-center justify-between mb-2 sm:mb-3">
            <span className="text-xs sm:text-sm font-medium">
              <Trans>Net Worth</Trans>
            </span>
            <span className="text-sm sm:text-xl font-bold tabular-nums">
              {formatCurrency(netWorth)}
            </span>
          </div>
        </div>
      )}

      {/* Assets Section */}
      <BreakdownSection
        title={showNetWorth ? t`Total Assets` : t`Assets`}
        total={totalAssets}
        categories={assetCategories}
        showPercent={showPercent}
        formatCurrency={formatCurrency}
        formatValue={formatValue}
      />

      {/* Liabilities Section */}
      {totalLiabilities > 0 && (
        <div className="border-t border-border/50 pt-4">
          <BreakdownSection
            title={showNetWorth ? t`Total Liabilities` : t`Liabilities`}
            total={totalLiabilities}
            categories={liabilityCategories}
            showPercent={showPercent}
            formatCurrency={formatCurrency}
            formatValue={formatValue}
          />
        </div>
      )}
    </div>
  );
}
