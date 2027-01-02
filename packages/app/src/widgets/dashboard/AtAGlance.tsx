import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useMemo } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@shared/ui/card';
import { useNavigate } from 'react-router-dom';
import { useUiStore } from '@shared/store/useUiStore';
import {
  useIncomeExpenseByPeriod,
  useOnBudgetBalance,
} from '@features/analytics/api/useAnalyticsQueries';
import { useAllAccountsMonthlyTransactions } from '@entities/transaction/api/useTransactions';
import {
  useMonthlyBudget,
  useTotalAssignedForBudgetPace,
  useReadyToAssign,
} from '@entities/budget/api/useMonthlyBudget';
import { useGoalsForMonth, useCycleFinancialsForGoals } from '@entities/goal/api/useGoals';
import {
  useProjectedTransactions,
  useRecurringOccurrences,
  useRecurringTemplates,
} from '@entities/recurring/api/useRecurringTransactions';
import { useActivityVisibilityOptions } from '@features/budget-planning/lib/useActivityVisibilityOptions';
import { ActivityVisibilityCheckboxes } from '@features/budget-planning/ui/ActivityVisibilityCheckboxes';
import { useAccounts } from '@entities/account/api/useAccounts';
import { useCategories } from '@entities/category/api/useCategories';
import { format, parseISO, startOfMonth, endOfMonth, subMonths, differenceInDays } from 'date-fns';
import { Progress } from '@shared/ui/progress';
import {
  TrendingDown,
  Target,
  Calendar,
  PiggyBank,
  Info,
  ChevronRight,
  CalendarClock,
} from 'lucide-react';
import {
  GoalCalculations,
  activeGoalsForMonth,
  type CategoryFinancials,
  Goal,
  GetMonthlyBudgetRow,
} from '@budgero/core/browser';
import { Popover, PopoverTrigger, PopoverContent } from '@shared/ui/popover';
import { formatMaskedMilli } from '@shared/lib/privacy/mask-numbers';
import { trendTextClass } from '@shared/lib/amount-color';
import { focusCategoryNavState } from '@shared/hooks/useFocusCategoryFromNavState';
import { cn } from '@shared/lib/utils';
import {
  computeCoverageMonths,
  computeOnBudgetMonthlyFlow,
  getBiggestOnBudgetOutflows,
  selectGoalsForAtAGlance,
} from './at-a-glance.utils';

export function AtAGlance() {
  const { t } = useLingui();

  const navigate = useNavigate();
  const selectedBudget = useUiStore((s) => s.selectedBudget);
  const globalLocalizer = useUiStore((s) => s.globalLocalizer);
  const privacyMaskNumbers = useUiStore((s) => s.privacyMaskNumbers);

  const budgetId = selectedBudget?.ID || 0;

  // Always use the real current month for this card
  const today = useMemo(() => new Date(), []);
  const currentMonthString = format(today, 'yyyy-MM');
  const todayISO = format(today, 'yyyy-MM-dd');
  const endOfMonthISO = format(endOfMonth(today), 'yyyy-MM-dd');
  // Previous 3 completed calendar months for a stable trailing burn rate.
  const trailingStartISO = format(startOfMonth(subMonths(today, 3)), 'yyyy-MM-dd');
  const trailingEndISO = format(endOfMonth(subMonths(today, 1)), 'yyyy-MM-dd');

  const { data: rawMonthTx = [] } = useAllAccountsMonthlyTransactions(budgetId, currentMonthString);
  const { data: accounts = [] } = useAccounts(budgetId);
  const { data: categories = [] } = useCategories(budgetId);
  const { includeScheduledTransactions, includeRecurrentTransactions } =
    useActivityVisibilityOptions();
  const { data: projectedTransactions = [] } = useProjectedTransactions(budgetId, {
    fromDate: format(startOfMonth(today), 'yyyy-MM-dd'),
    toDate: endOfMonthISO,
  });
  const { data: recurringTemplates = [] } = useRecurringTemplates(budgetId, true);

  const monthTx = useMemo(() => {
    const base = includeScheduledTransactions
      ? rawMonthTx
      : rawMonthTx.filter((tx) => String(tx.Date ?? '').slice(0, 10) <= todayISO);

    if (!includeRecurrentTransactions) return base;

    const accountsById = new Map(accounts.map((acc) => [acc.ID, acc]));
    const categoriesById = new Map(categories.map((cat) => [cat.ID, cat.Name]));
    const templatesById = new Map(recurringTemplates.map((tpl) => [tpl.id, tpl]));
    const extra: typeof rawMonthTx = [];

    for (const tx of projectedTransactions) {
      const day = String(tx.Date ?? '').slice(0, 10);
      if (day <= todayISO || day > endOfMonthISO) continue;
      const account = accountsById.get(tx.AccountID);
      const onBudget = Boolean(account?.OnBudget ?? true);
      if (!onBudget) continue;

      if (tx.Category === 'Split') {
        const tpl = templatesById.get(tx.RecurringTransactionID);
        if (!tpl?.splits) continue;
        tpl.splits.forEach((line, idx) => {
          if (line.transferAccountId != null) return;
          extra.push({
            ID: tx.ID * 1000 - idx,
            Date: tx.Date,
            CategoryID: line.categoryId ?? 0,
            Category: (line.categoryId != null ? categoriesById.get(line.categoryId) : '') ?? '',
            Memo: line.memo || tx.Memo,
            Payee: line.payee || tx.Payee,
            InflowConverted: line.inflow,
            OutflowConverted: line.outflow,
            InflowNative: line.inflow,
            OutflowNative: line.outflow,
            AccountID: tx.AccountID,
            Account: tx.Account,
            OnBudget: 1,
            IsProjected: true,
          } as (typeof rawMonthTx)[number]);
        });
      } else {
        extra.push({
          ID: tx.ID,
          Date: tx.Date,
          CategoryID: tx.CategoryID ?? 0,
          Category: tx.Category ?? '',
          Memo: tx.Memo,
          Payee: tx.Payee,
          InflowConverted: tx.InflowConverted,
          OutflowConverted: tx.OutflowConverted,
          InflowNative: tx.InflowNative,
          OutflowNative: tx.OutflowNative,
          AccountID: tx.AccountID,
          Account: tx.Account,
          OnBudget: 1,
          IsProjected: true,
        } as (typeof rawMonthTx)[number]);
      }
    }

    return extra.length > 0 ? [...base, ...extra] : base;
  }, [
    rawMonthTx,
    accounts,
    categories,
    recurringTemplates,
    projectedTransactions,
    includeScheduledTransactions,
    includeRecurrentTransactions,
    todayISO,
    endOfMonthISO,
  ]);
  const { data: budgetRows = [] } = useMonthlyBudget(currentMonthString, budgetId);
  const { data: monthGoals } = useGoalsForMonth(budgetId, currentMonthString);
  // Goals paused this month are not listed or counted.
  const goals = useMemo(
    () => activeGoalsForMonth(monthGoals, currentMonthString),
    [monthGoals, currentMonthString]
  );
  // Assignment history/planned amounts so recurring & target-date goals are
  // measured over their cycle, not just this month.
  const { data: cycleFinancials } = useCycleFinancialsForGoals(goals, currentMonthString);
  const { data: assignedForMonth = 0 } = useTotalAssignedForBudgetPace(
    [currentMonthString],
    budgetId
  );
  const { data: readyToAssign = 0 } = useReadyToAssign(budgetId, currentMonthString);
  const { data: onBudgetBalance = 0 } = useOnBudgetBalance(budgetId);
  const { data: trailingPeriods = [] } = useIncomeExpenseByPeriod(
    trailingStartISO,
    trailingEndISO,
    budgetId,
    'month'
  );
  const { data: upcomingOccurrences = [] } = useRecurringOccurrences(budgetId, {
    status: ['scheduled', 'ready'],
    fromDate: todayISO,
    toDate: endOfMonthISO,
  });

  const formatAmount = (milli: number) =>
    formatMaskedMilli(globalLocalizer, milli, privacyMaskNumbers);

  const biggestOutflows = useMemo(() => getBiggestOnBudgetOutflows(monthTx, 4), [monthTx]);

  const start = startOfMonth(today);
  const end = endOfMonth(today);
  const effectiveToday = today > end ? end : today < start ? start : today;
  const daysInMonth = differenceInDays(end, start) + 1;
  const daysElapsed = differenceInDays(effectiveToday, start) + 1;
  const daysRemaining = Math.max(0, differenceInDays(end, effectiveToday) + 1);
  const elapsedPct = Math.min(100, Math.max(0, (daysElapsed / daysInMonth) * 100));

  // On-budget monthly inflows & spending, excluding transfers and system
  // opening rows (such as Initial Debt).
  const { totalIncome, totalOutflow } = useMemo(
    () => computeOnBudgetMonthlyFlow(monthTx),
    [monthTx]
  );

  const spentPct = assignedForMonth ? Math.min(100, (totalOutflow / assignedForMonth) * 100) : 0;
  const budgetRemaining = assignedForMonth - totalOutflow;
  const safeDailySpend =
    budgetRemaining > 0 && daysRemaining > 0 ? Math.floor(budgetRemaining / daysRemaining) : 0;

  const paceDelta = spentPct - elapsedPct;
  const paceState =
    assignedForMonth === 0 ? 'neutral' : paceDelta <= 5 ? 'good' : paceDelta <= 15 ? 'warn' : 'bad';

  // Use the same calculation as goal management components via GoalCalculations
  const currencyCode = globalLocalizer?.resolvedOptions().currency;
  const {
    items: visibleGoals,
    fundedCount,
    totalCount: totalGoalsCount,
  } = useMemo(() => {
    const computed = goals
      .map((g: Goal) => {
        const row = budgetRows.find((r: GetMonthlyBudgetRow) => r.CategoryID === g.CategoryID);
        if (!row) return null;
        const cycle = cycleFinancials?.[g.CategoryID];
        const finances: CategoryFinancials = {
          available: Number(row?.Available || 0),
          assigned: Number(row?.Assigned || 0),
          activity: Number(row?.Activity || 0),
          currencyCode,
          historicalAssignments: cycle?.historicalAssignments,
          plannedAssignments: cycle?.plannedAssignments,
        };
        const progress = GoalCalculations.calculateProgress(
          g ?? null,
          finances,
          currentMonthString
        );
        return {
          id: g.ID,
          name: row?.Category || t`Goal`,
          categoryId: g.CategoryID,
          percentage: progress.percentage,
          amountSaved: progress.amountSaved,
          monthlyTarget: progress.monthlyTarget,
        };
      })
      .filter((g): g is NonNullable<typeof g> => g !== null);
    return selectGoalsForAtAGlance(computed, 4);
  }, [goals, budgetRows, cycleFinancials, currencyCode, currentMonthString, t]);

  const savingsRate = totalIncome > 0 ? ((totalIncome - totalOutflow) / totalIncome) * 100 : null;

  const { months: coverageMonths, usesTrailingAvg } = useMemo(
    () =>
      computeCoverageMonths({
        onBudgetBalance,
        trailingMonthlyExpenses: trailingPeriods.map((period) => period.TotalExpense || 0),
        currentMonthOutflow: totalOutflow,
        daysElapsed,
        daysInMonth,
      }),
    [onBudgetBalance, trailingPeriods, totalOutflow, daysElapsed, daysInMonth]
  );

  // Upcoming recurring bills (outflows, excluding transfers) due through month end.
  const upcomingBills = useMemo(() => {
    let count = 0;
    let total = 0;
    for (const occurrence of upcomingOccurrences) {
      const { template } = occurrence;
      if (template.direction !== 'outflow' || template.toAccountId) continue;
      count += 1;
      total += Math.abs(template.budgetAmount ?? template.amount);
    }
    return { count, total };
  }, [upcomingOccurrences]);

  const navigateToCategory = (categoryId: number) => {
    void navigate('/budgeting', { state: focusCategoryNavState(categoryId) });
  };

  const navigateToTransaction = (transactionId: number) => {
    try {
      localStorage.setItem('selectedTransactionId', String(transactionId));
    } catch {
      // Ignore storage failures in private browsing modes.
    }
    void navigate('/accounts/all');
  };

  const monthLabel = format(today, 'MMMM yyyy');

  return (
    <Card className="relative overflow-hidden">
      <CardHeader className="space-y-2 pb-3">
        <CardTitle className="text-lg sm:text-xl font-semibold flex items-center gap-2">
          <Trans>
            <Calendar className="h-5 w-5 text-muted-foreground" />
            {monthLabel} At a Glance
          </Trans>
        </CardTitle>
        <ActivityVisibilityCheckboxes />
      </CardHeader>
      <CardContent className="pt-0">
        {/* Top Row: Biggest Transactions, Goals Progress, Budget Pacing, Financial Stats */}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
          {/* Biggest Transactions */}
          <div className="space-y-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-foreground pb-2 border-b border-border/30">
              <Trans>
                <TrendingDown className="h-4 w-4" />
                Biggest Transactions
              </Trans>
            </div>
            <div className="space-y-1.5">
              {biggestOutflows.length === 0 ? (
                <div className="text-sm text-muted-foreground py-3 text-center rounded-lg bg-muted/30">
                  <Trans>No outflows</Trans>
                </div>
              ) : (
                biggestOutflows.map((txn) => {
                  const primaryLabel = txn.Payee?.trim() || txn.Memo?.trim() || t`No payee`;
                  return (
                    <button
                      key={txn.ID}
                      type="button"
                      onClick={() => navigateToTransaction(txn.ID)}
                      className="w-full text-left p-2 rounded-lg bg-muted/20 hover:bg-muted/40 transition-colors cursor-pointer"
                    >
                      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                        <span className="truncate" title={txn.Category || t`Uncategorized`}>
                          {format(parseISO(txn.Date), 'MMM d')} • {txn.Category || t`Uncategorized`}
                        </span>
                        <span className="shrink-0 font-semibold text-destructive tabular-nums">
                          {formatAmount(txn.OutflowConverted || 0)}
                        </span>
                      </div>
                      <div
                        className="mt-0.5 text-xs sm:text-[0.8125rem] font-medium text-foreground/90 truncate"
                        title={txn.Memo || primaryLabel}
                      >
                        {primaryLabel}
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>

          {/* Goals Progress */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2 text-sm font-semibold text-foreground pb-2 border-b border-border/30">
              <span className="flex items-center gap-2">
                <Target className="h-4 w-4" />
                <Trans>Goals Progress</Trans>
              </span>
              {totalGoalsCount > 0 && (
                <span className="rounded-full bg-muted px-2 py-0.5 text-[0.6875rem] font-medium text-muted-foreground tabular-nums">
                  {fundedCount}/{totalGoalsCount}
                </span>
              )}
            </div>
            <div className="space-y-1.5">
              {visibleGoals.length === 0 ? (
                <div className="text-sm text-muted-foreground py-3 text-center rounded-lg bg-muted/30">
                  {monthGoals.length > 0 && goals.length === 0 ? (
                    <Trans>All goals are paused this month</Trans>
                  ) : (
                    <Trans>No goals yet</Trans>
                  )}
                </div>
              ) : (
                visibleGoals.map((g) => {
                  const remaining = Math.max(0, g.monthlyTarget - g.amountSaved);
                  const isFunded = g.percentage >= 100;
                  return (
                    <button
                      key={g.id}
                      type="button"
                      onClick={() => navigateToCategory(g.categoryId)}
                      className="w-full text-left p-2 rounded-lg bg-muted/20 hover:bg-muted/40 transition-colors cursor-pointer"
                    >
                      <div className="flex items-center justify-between gap-2 text-xs mb-1">
                        <span className="font-medium text-foreground/90 truncate">{g.name}</span>
                        <span className="shrink-0 text-muted-foreground tabular-nums">
                          {Math.round(g.percentage)}%
                        </span>
                      </div>
                      <Progress
                        value={Math.min(100, g.percentage)}
                        className={cn(
                          'h-1.5',
                          isFunded && '[&>[data-slot=progress-indicator]]:bg-success'
                        )}
                      />
                      {remaining > 0 && (
                        <div className="mt-1 text-[0.6875rem] text-muted-foreground tabular-nums">
                          <Trans>{formatAmount(remaining)} left</Trans>
                        </div>
                      )}
                    </button>
                  );
                })
              )}
            </div>
          </div>

          {/* Budget Pacing */}
          <div className="space-y-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-foreground pb-2 border-b border-border/30">
              <Trans>
                <Target className="h-4 w-4" />
                Budget Pacing
              </Trans>
            </div>
            <div className="space-y-2.5 p-2.5 rounded-lg bg-muted/20">
              <div className="space-y-1">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-muted-foreground">
                    <Trans>Time elapsed</Trans>
                  </span>
                  <span className="tabular-nums">{Math.round(elapsedPct)}%</span>
                </div>
                <Progress value={elapsedPct} className="h-2" />
              </div>
              <div className="space-y-1">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-muted-foreground">
                    <Trans>Budget spent</Trans>
                  </span>
                  <span className="tabular-nums">{Math.round(spentPct)}%</span>
                </div>
                <Progress
                  value={spentPct}
                  className={`h-2 ${
                    paceState === 'good'
                      ? '[&>[data-slot=progress-indicator]]:bg-green-500'
                      : paceState === 'warn'
                        ? '[&>[data-slot=progress-indicator]]:bg-yellow-500'
                        : paceState === 'bad'
                          ? '[&>[data-slot=progress-indicator]]:bg-red-500'
                          : ''
                  }`}
                />
              </div>
              <div className="flex items-center justify-between gap-2 pt-0.5">
                <div className="flex items-center gap-1.5">
                  {paceState === 'good' && (
                    <div className="h-1.5 w-1.5 rounded-full bg-green-500" />
                  )}
                  {paceState === 'warn' && (
                    <div className="h-1.5 w-1.5 rounded-full bg-yellow-500" />
                  )}
                  {paceState === 'bad' && <div className="h-1.5 w-1.5 rounded-full bg-red-500" />}
                  <span
                    className={`text-xs font-medium ${
                      paceState === 'good'
                        ? 'text-green-600'
                        : paceState === 'warn'
                          ? 'text-yellow-600'
                          : paceState === 'bad'
                            ? 'text-red-600'
                            : 'text-muted-foreground'
                    }`}
                  >
                    {assignedForMonth === 0
                      ? t`No budget assigned`
                      : paceState === 'good'
                        ? t`On track`
                        : paceState === 'warn'
                          ? t`Ahead of pace`
                          : t`Over pace`}
                  </span>
                </div>
                {assignedForMonth > 0 && (
                  <span className="text-[0.6875rem] text-muted-foreground tabular-nums">
                    {plural(daysRemaining, { one: '#d left', other: '#d left' })}
                  </span>
                )}
              </div>

              {assignedForMonth > 0 && (
                <div className="space-y-1 border-t border-border/50 pt-2 text-xs tabular-nums">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-muted-foreground">
                      <Trans>Spent</Trans>
                    </span>
                    <span className="font-medium text-foreground">
                      {formatAmount(totalOutflow)} / {formatAmount(assignedForMonth)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-muted-foreground">
                      {budgetRemaining >= 0 ? <Trans>Remaining</Trans> : <Trans>Over budget</Trans>}
                    </span>
                    <span
                      className={cn(
                        'font-semibold',
                        budgetRemaining >= 0 ? 'text-success' : 'text-destructive'
                      )}
                    >
                      {formatAmount(Math.abs(budgetRemaining))}
                    </span>
                  </div>
                  {safeDailySpend > 0 && (
                    <div className="flex items-center justify-between gap-2 text-[0.6875rem] text-muted-foreground">
                      <span>
                        <Trans>Daily pace left</Trans>
                      </span>
                      <span className="font-medium text-foreground">
                        <Trans>{formatAmount(safeDailySpend)}/d</Trans>
                      </span>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Financial Stats */}
          <div className="space-y-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-foreground pb-2 border-b border-border/30">
              <Trans>
                <PiggyBank className="h-4 w-4" />
                Financial Stats
              </Trans>
            </div>
            <div className="grid grid-cols-1 gap-2">
              {/* Ready to Assign — clickable shortcut to Planning */}
              <button
                type="button"
                onClick={() => void navigate('/budgeting')}
                className="group w-full text-left p-2 rounded-lg bg-gradient-to-br from-muted/30 to-muted/50 border hover:border-border transition-colors cursor-pointer"
              >
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span>
                    <Trans>Ready to Assign</Trans>
                  </span>
                  <ChevronRight className="size-3.5 opacity-60 transition-transform group-hover:translate-x-0.5" />
                </div>
                <div
                  className={cn(
                    'text-sm font-bold tabular-nums',
                    readyToAssign > 0
                      ? 'text-success'
                      : readyToAssign < 0
                        ? 'text-destructive'
                        : 'text-foreground'
                  )}
                >
                  {formatAmount(readyToAssign)}
                </div>
              </button>

              {/* Savings Rate + MTD Cashflow */}
              <div className="p-2 rounded-lg bg-gradient-to-br from-muted/30 to-muted/50 border">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-xs text-muted-foreground flex items-center gap-1">
                    <Trans>
                      Savings Rate
                      <Popover>
                        <PopoverTrigger asChild>
                          <button
                            type="button"
                            className="text-muted-foreground hover:text-foreground"
                          >
                            <Info className="h-3 w-3" />
                          </button>
                        </PopoverTrigger>
                        <PopoverContent sheet={false} className="w-64 text-xs" modal>
                          <Trans>
                            Percentage of on-budget income not spent this month: (Income -
                            Outflows)/Income.
                          </Trans>
                        </PopoverContent>
                      </Popover>
                    </Trans>
                  </div>
                  <div
                    className={cn(
                      'text-sm font-bold tabular-nums',
                      savingsRate === null ? 'text-muted-foreground' : trendTextClass(savingsRate)
                    )}
                  >
                    {savingsRate === null ? '—' : `${Math.round(savingsRate)}%`}
                  </div>
                </div>
                <div className="mt-1 flex items-center justify-between gap-2 text-[0.6875rem] tabular-nums">
                  <span className="text-success truncate">+{formatAmount(totalIncome)}</span>
                  <span className="text-destructive truncate">-{formatAmount(totalOutflow)}</span>
                </div>
              </div>

              {/* Coverage + Upcoming Bills */}
              <div className="grid grid-cols-2 gap-2">
                <div className="p-2 rounded-lg bg-gradient-to-br from-muted/30 to-muted/50 border">
                  <div className="text-xs text-muted-foreground flex items-center gap-1">
                    <Trans>Coverage</Trans>
                    <Popover>
                      <PopoverTrigger asChild>
                        <button
                          type="button"
                          className="text-muted-foreground hover:text-foreground"
                        >
                          <Info className="h-3 w-3" />
                        </button>
                      </PopoverTrigger>
                      <PopoverContent sheet={false} className="w-64 text-xs" modal>
                        {usesTrailingAvg ? (
                          <Trans>
                            Months your active on-budget liquid balance covers based on your 3-month
                            average monthly spend.
                          </Trans>
                        ) : (
                          <Trans>
                            Months your active on-budget liquid balance covers at this month&apos;s
                            projected spend rate.
                          </Trans>
                        )}
                      </PopoverContent>
                    </Popover>
                  </div>
                  <div className="text-sm font-bold tabular-nums">
                    {coverageMonths === null ? '—' : <Trans>{coverageMonths.toFixed(1)}mo</Trans>}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => void navigate('/recurring')}
                  className="group text-left p-2 rounded-lg bg-gradient-to-br from-muted/30 to-muted/50 border hover:border-border transition-colors cursor-pointer"
                >
                  <div className="text-xs text-muted-foreground flex items-center justify-between gap-1">
                    <span className="flex items-center gap-1 truncate">
                      <CalendarClock className="size-3 shrink-0" />
                      <Trans>Bills left</Trans>
                    </span>
                    <ChevronRight className="size-3 shrink-0 opacity-60 transition-transform group-hover:translate-x-0.5" />
                  </div>
                  <div className="text-sm font-bold tabular-nums truncate">
                    {upcomingBills.count === 0 ? (
                      <span className="text-muted-foreground font-medium">
                        <Trans>None</Trans>
                      </span>
                    ) : (
                      formatAmount(upcomingBills.total)
                    )}
                  </div>
                  {upcomingBills.count > 0 && (
                    <div className="text-[0.6875rem] text-muted-foreground tabular-nums">
                      {plural(upcomingBills.count, { one: '# bill', other: '# bills' })}
                    </div>
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
