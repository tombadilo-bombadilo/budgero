import { Trans, useLingui } from '@lingui/react/macro';
import { useMemo, useState } from 'react';
import {
  toDecimal,
  ZERO_MILLI,
  goalTargetCurrency,
  type MilliUnits,
  type Goal,
  GoalCalculations,
  GoalType,
  GoalPurpose,
  getCycleMonths,
  isValidCycleMonths,
  MIN_GOAL_CYCLE_MONTHS,
  MAX_GOAL_CYCLE_MONTHS,
  GOAL_CYCLE_MONTHS_ERROR,
  applyGoalTimeframePlan,
  describeGoalTimeframeChange,
  goalTimeframeSpan,
  planGoalTimeframeChange,
  validateGoalTimeframeChange,
} from '@budgero/core/browser';
import { Button } from '@shared/ui/button';
import { Label } from '@shared/ui/label';
import { CalculatorCell } from '@shared/ui/calculator-cell';
import { Popover, PopoverContent, PopoverTrigger } from '@shared/ui/popover';
import { MonthYearCalendar } from '@shared/ui/MonthYearCalendar';
import {
  Target,
  Calendar as CalendarIcon,
  AlertCircle,
  Save,
  Wallet,
  ArrowUpFromLine,
  CalendarClock,
  PiggyBank,
  Repeat,
  RefreshCw,
  Flag,
} from 'lucide-react';
import { Input } from '@shared/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@shared/ui/select';
import { format } from 'date-fns';
import { cn } from '@shared/lib/utils';
import { CurrencySelector } from '@features/currencies/ui/CurrencySelector';
import { describeLocalizedGoalCycle } from '../lib/goal-cycle-label';
import {
  defaultGoalTimeframe,
  goalSaveAction,
  timeframeChangeOf,
  type GoalTimeframeChoice,
} from '../lib/goal-timeframe';
import { GoalTimeframeFields, GoalTimeframeNotices } from './GoalTimeframeFields';
import { goalCurrencyFormatter } from '../lib/goal-currency';

interface GoalFormProps {
  /** The goal of the viewed month (currentMonth), when editing. */
  goal?: Goal | null;
  /** Every timeframe of the category's goal (for the months the save affects). */
  timeframes?: readonly Goal[];
  categoryId: number;
  categoryName: string;
  budgetId: number;
  currentMonth: string;
  formatter: Intl.NumberFormat;
  onSave: (goalData: Partial<Goal>, timeframe: GoalTimeframeChoice) => Promise<void>;
  onCancel: () => void;
  onDelete?: () => Promise<void>;
  isSaving?: boolean;
  isDeleting?: boolean;
  /** One line pinned above the form (the first-steps walkthrough hint). */
  notice?: React.ReactNode;
  /** The budget's currency (default: the formatter's). */
  budgetCurrency?: string;
  /** The budget's number format, for amounts in another currency. */
  numberFormat?: string;
  /**
   * Shows what a target in another currency is in the budget currency
   * (needs the runtime; GoalSection passes it, plain renders go without).
   */
  ConversionPreview?: React.ComponentType<{ target: MilliUnits; currency: string }>;
}

/**
 * Each "goal preset" maps a user-friendly concept to the internal GoalType + GoalPurpose.
 * Listed in pairs per cadence: "Available" (have it ready) before "Allocation"
 * (put aside a fixed amount).
 *
 * 1. monthly-available  → MONTHLY    + SPENDING  — "Have X available each month"
 * 2. monthly-allocation → MONTHLY_SAVINGS + SAVINGS — "Assign X each month"
 * 3. yearly-available   → YEARLY     + SPENDING  — "Have X available by date"
 * 4. yearly-allocation  → TARGET_DATE + SAVINGS  — "Allocate X total by date"
 * 5/6. periodic-*      → same as yearly-*, repeating every N months
 * 7. target-balance     → TARGET_BALANCE + SAVINGS — "Have X available", no date or repeat
 */
type GoalPreset =
  | 'monthly-available'
  | 'monthly-allocation'
  | 'yearly-allocation'
  | 'yearly-available'
  | 'periodic-allocation'
  | 'periodic-available'
  | 'target-balance';

function presetFromGoal(goal: Goal): GoalPreset {
  if (goal.Type === GoalType.MONTHLY) return 'monthly-available';
  if (goal.Type === GoalType.MONTHLY_SAVINGS) return 'monthly-allocation';
  if (goal.Type === GoalType.TARGET_BALANCE) return 'target-balance';
  const cycle = getCycleMonths(goal);
  const periodic = cycle !== null && cycle !== 12;
  if (goal.Type === GoalType.TARGET_DATE)
    return periodic ? 'periodic-allocation' : 'yearly-allocation';
  if (goal.Type === GoalType.YEARLY) return periodic ? 'periodic-available' : 'yearly-available';
  return 'monthly-available';
}

/** Cadence for periodic presets: quarterly | every 6 months | custom N. */
type PeriodMode = '3' | '6' | 'custom';
const PERIOD_PRESETS = [3, 6];

function parseGoalDate(value: string | undefined): Date | null {
  if (!value) return null;
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (dateOnly) return new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]));
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Where a new repeating goal starts: today, or the 1st when another month is on screen. */
function defaultPeriodStart(viewedMonth: string): Date {
  const today = new Date();
  if (format(today, 'yyyy-MM') === viewedMonth) return today;
  return new Date(Number(viewedMonth.slice(0, 4)), Number(viewedMonth.slice(5, 7)) - 1, 1);
}

/** Last day of the month that is `months - 1` months after `start`'s month. */
function endOfPeriod(start: Date, months: number): Date {
  return new Date(start.getFullYear(), start.getMonth() + months, 0);
}

const NO_TIMEFRAMES: readonly Goal[] = [];

export function GoalForm({
  goal,
  timeframes = NO_TIMEFRAMES,
  categoryId,
  categoryName,
  budgetId,
  currentMonth,
  formatter,
  onSave,
  onCancel,
  onDelete,
  isSaving = false,
  isDeleting = false,
  notice,
  budgetCurrency: budgetCurrencyProp,
  numberFormat,
  ConversionPreview,
}: GoalFormProps) {
  const { t } = useLingui();
  const budgetCurrency = budgetCurrencyProp ?? formatter.resolvedOptions().currency ?? 'USD';
  // The target's currency: the budget's unless the goal was set in another one.
  const [targetCurrency, setTargetCurrency] = useState(
    () => goalTargetCurrency(goal, budgetCurrency) ?? budgetCurrency
  );
  const isForeignTarget = targetCurrency !== budgetCurrency;
  const targetFormatter = useMemo(
    () => (isForeignTarget ? goalCurrencyFormatter(targetCurrency, numberFormat) : formatter),
    [isForeignTarget, targetCurrency, numberFormat, formatter]
  );

  const GOAL_PRESETS: {
    key: GoalPreset;
    type: GoalType;
    purpose: GoalPurpose;
    icon: React.ReactNode;
    title: string;
    subtitle: string;
    buildExample: (amount: string, date: string) => string;
    /** Yearly presets: pick a target date (optionally repeating every year). */
    needsDate: boolean;
    /** Periodic presets: pick a start date + cadence; the target date is derived. */
    periodic?: boolean;
  }[] = [
    {
      key: 'monthly-available',
      type: GoalType.MONTHLY,
      purpose: GoalPurpose.SPENDING,
      icon: <Wallet className="h-4 w-4" />,
      title: t`Monthly Available Target`,
      subtitle: t`Start every month with this much`,
      buildExample: (amount) => t`e.g. Groceries — start each month with ${amount}`,
      needsDate: false,
    },
    {
      key: 'monthly-allocation',
      type: GoalType.MONTHLY_SAVINGS,
      purpose: GoalPurpose.SAVINGS,
      icon: <ArrowUpFromLine className="h-4 w-4" />,
      title: t`Monthly Allocation Target`,
      subtitle: t`Assign a fixed amount every month`,
      buildExample: (amount) => t`e.g. Savings — put aside ${amount} each month`,
      needsDate: false,
    },
    {
      key: 'yearly-available',
      type: GoalType.YEARLY,
      purpose: GoalPurpose.SPENDING,
      icon: <PiggyBank className="h-4 w-4" />,
      title: t`Yearly Available Target`,
      subtitle: t`Have the amount ready by a date`,
      buildExample: (amount, date) => t`e.g. Car registration — need ${amount} ready by ${date}`,
      needsDate: true,
    },
    {
      key: 'yearly-allocation',
      type: GoalType.TARGET_DATE,
      purpose: GoalPurpose.SAVINGS,
      icon: <CalendarClock className="h-4 w-4" />,
      title: t`Yearly Allocation Target`,
      subtitle: t`Put aside a total by a date`,
      buildExample: (amount, date) => t`e.g. Vacation — allocate ${amount} total by ${date}`,
      needsDate: true,
    },
    {
      key: 'periodic-available',
      type: GoalType.YEARLY,
      purpose: GoalPurpose.SPENDING,
      icon: <RefreshCw className="h-4 w-4" />,
      title: t`Periodic Available Target`,
      subtitle: t`Have it ready every few months`,
      buildExample: (amount) => t`e.g. Insurance — have ${amount} ready every 6 months`,
      needsDate: false,
      periodic: true,
    },
    {
      key: 'periodic-allocation',
      type: GoalType.TARGET_DATE,
      purpose: GoalPurpose.SAVINGS,
      icon: <Repeat className="h-4 w-4" />,
      title: t`Periodic Allocation Target`,
      subtitle: t`Put aside a total every few months`,
      buildExample: (amount) => t`e.g. Quarterly tax — allocate ${amount} every 3 months`,
      needsDate: false,
      periodic: true,
    },
    {
      key: 'target-balance',
      type: GoalType.TARGET_BALANCE,
      purpose: GoalPurpose.SAVINGS,
      icon: <Flag className="h-4 w-4" />,
      title: t`Target Balance`,
      subtitle: t`Build up to an amount, no date`,
      buildExample: (amount) => t`e.g. Emergency fund — build up to ${amount}`,
      needsDate: false,
    },
  ];

  const isEditing = !!goal;

  const [selectedPreset, setSelectedPreset] = useState<GoalPreset>(
    goal ? presetFromGoal(goal) : 'monthly-available'
  );
  // Create: the full list, open. Edit (or after a pick): just the chosen type.
  const [pickerOpen, setPickerOpen] = useState(!goal);
  const [target, setTarget] = useState(goal?.Target ?? ZERO_MILLI);
  const [targetDate, setTargetDate] = useState<Date>(() => {
    if (goal?.TargetDate) return new Date(goal.TargetDate);
    const date = new Date();
    date.setMonth(date.getMonth() + 6);
    return date;
  });
  const [dateOpen, setDateOpen] = useState(false);
  const initialCycle = goal ? getCycleMonths(goal) : null;
  // Yearly presets: repeat every year or not at all.
  const [repeatsYearly, setRepeatsYearly] = useState(initialCycle === 12);
  // Periodic presets: start date + cadence (quarterly | 6 months | custom N).
  const [periodStart, setPeriodStart] = useState<Date>(
    () => parseGoalDate(goal?.StartDate) ?? defaultPeriodStart(currentMonth)
  );
  const [periodStartOpen, setPeriodStartOpen] = useState(false);
  const [periodMode, setPeriodMode] = useState<PeriodMode>(() => {
    if (initialCycle === null || initialCycle === 12) return '3';
    return PERIOD_PRESETS.includes(initialCycle) ? (String(initialCycle) as PeriodMode) : 'custom';
  });
  const [customCycleMonths, setCustomCycleMonths] = useState<string>(() =>
    initialCycle !== null && initialCycle !== 12 && !PERIOD_PRESETS.includes(initialCycle)
      ? String(initialCycle)
      : ''
  );
  const [errors, setErrors] = useState<string[]>([]);
  const [timeframe, setTimeframe] = useState<GoalTimeframeChoice>(() =>
    defaultGoalTimeframe(goal, timeframes, currentMonth)
  );

  const activePreset = GOAL_PRESETS.find((p) => p.key === selectedPreset) ?? GOAL_PRESETS[0];
  const isPeriodic = !!activePreset.periodic;

  // Effective recurring/cadence for the active preset.
  const recurring = isPeriodic || (activePreset.needsDate && repeatsYearly);
  const cycleMonths: number | null = !recurring
    ? null
    : isPeriodic
      ? periodMode === 'custom'
        ? Number(customCycleMonths)
        : Number(periodMode)
      : 12;
  const cycleMonthsValid = !recurring || isValidCycleMonths(cycleMonths);
  // Periodic goals: the target date is the end of the first cycle.
  const derivedTargetDate = useMemo(
    () => (isPeriodic && cycleMonthsValid ? endOfPeriod(periodStart, cycleMonths ?? 3) : null),
    [isPeriodic, cycleMonthsValid, periodStart, cycleMonths]
  );
  const effectiveTargetDate = isPeriodic ? (derivedTargetDate ?? targetDate) : targetDate;
  const effectiveStartDate = isPeriodic
    ? format(periodStart, 'yyyy-MM-dd')
    : goal?.StartDate || `${currentMonth}-01`;

  // Live preview of the cycle the progress maths will use, from the same core
  // function, so the editor and the card can never disagree.
  const cyclePreview = useMemo(() => {
    if (!recurring || !cycleMonthsValid) return null;
    const c = GoalCalculations.computeCycle(
      {
        ID: goal?.ID ?? 0,
        Type: GoalType.TARGET_DATE,
        Purpose: GoalPurpose.SAVINGS,
        CategoryID: categoryId,
        Target: ZERO_MILLI,
        StartDate: effectiveStartDate,
        TargetDate: effectiveTargetDate.toISOString(),
        Recurring: true,
        CycleMonths: cycleMonths,
      },
      currentMonth
    );
    const label = (m: string) =>
      format(new Date(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 1, 1), 'MMM yyyy');
    return {
      rangeLabel: `${label(c.cycleStart)} – ${label(c.cycleEnd)}`,
      targetDate: c.cycleTargetDate,
    };
  }, [
    recurring,
    cycleMonthsValid,
    cycleMonths,
    effectiveTargetDate,
    effectiveStartDate,
    currentMonth,
    goal,
    categoryId,
  ]);

  // The months the save covers, and what it does to the goal's other months.
  const saveAction = goalSaveAction(goal, timeframes, timeframe, currentMonth);
  const timeframeChange = timeframeChangeOf(saveAction, goal, effectiveStartDate);
  const timeframeError = validateGoalTimeframeChange(timeframeChange);
  // A handful of rows: recomputed on every render.
  const timeframeNotices = timeframeError
    ? []
    : describeGoalTimeframeChange(timeframes, timeframeChange, {
        editing: goal,
        viewedMonth: currentMonth,
      });
  const savedRange = (() => {
    if (timeframeError) return { from: null, to: null };
    const plan = planGoalTimeframeChange(timeframes, timeframeChange);
    const marker = { ...(goal ?? {}), ID: plan.overwrite ?? -1 } as Goal;
    const after = applyGoalTimeframePlan(timeframes, plan, timeframeChange, marker);
    const own = after.find((entry) => entry.ID === marker.ID);
    const span = own ? goalTimeframeSpan(after, own) : null;
    return span ? { from: span.from, to: span.to } : { from: null, to: null };
  })();

  const handlePresetChange = (key: GoalPreset) => {
    setSelectedPreset(key);
    setErrors([]);
    setPickerOpen(false);
  };

  const validateForm = (): boolean => {
    const validationResult = GoalCalculations.validateGoal({
      Type: activePreset.type,
      Purpose: activePreset.purpose,
      Target: target,
      CategoryID: categoryId,
      StartDate: effectiveStartDate,
      TargetDate:
        activePreset.needsDate || isPeriodic ? effectiveTargetDate.toISOString() : undefined,
      Recurring: recurring,
      CycleMonths: recurring ? cycleMonths : null,
    });
    const allErrors = [...validationResult.errors];
    if (recurring && !cycleMonthsValid && !allErrors.includes(GOAL_CYCLE_MONTHS_ERROR)) {
      allErrors.push(GOAL_CYCLE_MONTHS_ERROR);
    }
    if (timeframeError) allErrors.push(t`The end month must not be before the start month.`);
    setErrors(allErrors);
    return allErrors.length === 0;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!validateForm()) return;

    const preset = activePreset;
    const goalData: Partial<Goal> = {
      Type: preset.type,
      Purpose: preset.purpose,
      CategoryID: categoryId,
      Target: target,
      StartDate: effectiveStartDate,
      BudgetID: budgetId,
      TargetCurrency: isForeignTarget ? targetCurrency : null,
    };

    if (preset.needsDate || isPeriodic) {
      goalData.TargetDate = effectiveTargetDate.toISOString();
      goalData.Recurring = recurring;
      goalData.CycleMonths = recurring ? cycleMonths : null;
    } else {
      // Monthly presets never repeat: clear any cadence left over from a
      // previous dated preset so the stored row doesn't keep Recurring=1.
      goalData.Recurring = false;
      goalData.CycleMonths = null;
    }

    await onSave(goalData, timeframe);
  };

  const example = activePreset.buildExample(
    target > 0 ? targetFormatter.format(toDecimal(target)) : 'X',
    format(targetDate, 'MMM d, yyyy')
  );

  /** One compact type row: icon, title, one line; the example only on the chosen one. */
  const presetBody = (preset: (typeof GOAL_PRESETS)[number], isActive: boolean) => (
    <>
      <span
        className={cn(
          'flex h-7 w-7 shrink-0 items-center justify-center rounded-md transition-colors',
          isActive ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground'
        )}
      >
        {preset.icon}
      </span>
      <span className="min-w-0 flex-1">
        <span
          className={cn(
            'block text-sm font-semibold leading-tight',
            isActive ? 'text-primary' : 'text-foreground'
          )}
        >
          {preset.title}
        </span>
        <span className="block text-xs leading-snug text-muted-foreground">{preset.subtitle}</span>
        {isActive && (
          <span
            className="mt-0.5 block text-[0.6875rem] italic leading-snug text-muted-foreground/70"
            data-testid="goal-preset-example"
          >
            {example}
          </span>
        )}
      </span>
    </>
  );

  return (
    <form onSubmit={handleSubmit} className="flex min-h-0 w-full flex-1 flex-col">
      {notice && <div className="shrink-0 px-3 pt-3 pr-10 sm:px-6 sm:pt-6 sm:pr-12">{notice}</div>}
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-3 py-3 sm:px-6 sm:py-5">
        <div className={cn('space-y-1', !notice && 'pr-7')}>
          <h2 className="flex items-center gap-2 text-base font-semibold leading-tight sm:text-lg">
            <Trans>
              <Target className="h-5 w-5 shrink-0" />
              {isEditing ? t`Edit Goal` : t`Create Goal`} for {categoryName}
            </Trans>
          </h2>
          <p className="text-sm text-muted-foreground">
            <Trans>Choose how you want to track this category.</Trans>
          </p>
        </div>

        <div className="space-y-4">
          {/* ── Goal Type Selection ── */}
          <div className="space-y-2">
            <Label
              id="goal-type-label"
              className="text-xs uppercase tracking-wider text-muted-foreground"
            >
              <Trans>Goal Type</Trans>
            </Label>
            {pickerOpen ? (
              <div className="grid gap-1" role="group" aria-labelledby="goal-type-label">
                {GOAL_PRESETS.map((preset) => {
                  const isActive = selectedPreset === preset.key;
                  return (
                    <button
                      key={preset.key}
                      type="button"
                      aria-pressed={isActive}
                      data-testid={`goal-preset-${preset.key}`}
                      onClick={() => handlePresetChange(preset.key)}
                      className={cn(
                        'flex w-full items-center gap-2.5 rounded-lg border px-2.5 py-1.5 text-left transition-colors',
                        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                        isActive
                          ? 'border-primary bg-primary/[0.04] ring-1 ring-primary/20 dark:bg-primary/10'
                          : 'border-border/60 hover:border-border hover:bg-muted/30'
                      )}
                    >
                      {presetBody(preset, isActive)}
                    </button>
                  );
                })}
              </div>
            ) : (
              <div
                className="flex items-center gap-2.5 rounded-lg border border-primary bg-primary/[0.04] px-2.5 py-1.5 ring-1 ring-primary/20 dark:bg-primary/10"
                data-testid="goal-preset-selected"
              >
                {presetBody(activePreset, true)}
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 shrink-0 px-2 text-xs"
                  aria-expanded={false}
                  onClick={() => setPickerOpen(true)}
                >
                  <Trans>Change type</Trans>
                </Button>
              </div>
            )}
          </div>

          {/* ── Target Amount ── */}
          <div className="space-y-2">
            <Label className="text-xs uppercase tracking-wider text-muted-foreground">
              <Trans>Target Amount</Trans>
            </Label>
            <CalculatorCell
              value={target}
              onCommit={setTarget}
              formatter={targetFormatter.format}
              localizer={targetFormatter}
              inputAlign="center"
              placeholder={t`Enter amount`}
              zeroAsEmpty
              useFormatterForDisplay
              displayClassName="text-sm font-medium border-2 rounded-md px-3 py-2 h-10 flex items-center justify-center bg-background hover:border-primary/40 transition-colors"
              inputClassName="text-sm h-10"
            />
            <p className="text-xs text-muted-foreground">
              {selectedPreset === 'monthly-available' &&
                t`The available balance you want in this category each month.`}
              {selectedPreset === 'monthly-allocation' &&
                t`How much you want to assign to this category every month.`}
              {selectedPreset === 'yearly-allocation' &&
                t`The total amount to allocate across the period. Monthly target is calculated automatically.`}
              {selectedPreset === 'yearly-available' &&
                t`The amount you need available in this category by the target date.`}
              {selectedPreset === 'periodic-allocation' &&
                t`The total to allocate in each cycle. Monthly target is calculated automatically.`}
              {selectedPreset === 'periodic-available' &&
                t`The amount you need available by the end of each cycle.`}
              {selectedPreset === 'target-balance' &&
                t`The balance you want to build up in this category. Spending lowers it again.`}
            </p>
            <div className="flex flex-wrap items-end gap-x-3 gap-y-1">
              <div className="w-36 shrink-0">
                <CurrencySelector
                  value={targetCurrency}
                  onValueChange={setTargetCurrency}
                  label={t`Goal currency`}
                  kind="fiat"
                  compact
                  needsConnection={false}
                  data-testid="goal-currency-select"
                />
              </div>
              {isForeignTarget ? (
                <div className="min-w-0 flex-1 space-y-0.5 pb-1 text-xs text-muted-foreground">
                  {ConversionPreview && target > 0 && (
                    <ConversionPreview target={target} currency={targetCurrency} />
                  )}
                  <p>
                    <Trans>
                      Funding and progress use this amount in {budgetCurrency}, at the current rate.
                    </Trans>{' '}
                    <button
                      type="button"
                      className="underline underline-offset-2 hover:text-foreground"
                      onClick={() => setTargetCurrency(budgetCurrency)}
                      data-testid="goal-currency-reset"
                    >
                      <Trans>Use {budgetCurrency}</Trans>
                    </button>
                  </p>
                </div>
              ) : (
                <p className="min-w-0 flex-1 pb-1 text-xs text-muted-foreground">
                  <Trans>Saving for something priced in another currency? Pick it here.</Trans>
                </p>
              )}
            </div>
          </div>

          {/* ── Target Date (yearly goals only) ── */}
          {activePreset.needsDate && (
            <div className="space-y-3">
              <Label className="text-xs uppercase tracking-wider text-muted-foreground">
                <Trans>Target Date</Trans>
              </Label>
              <Popover open={dateOpen} onOpenChange={setDateOpen}>
                <PopoverTrigger asChild>
                  <Button
                    type="button"
                    variant="outline"
                    className="w-full justify-start text-left font-normal"
                  >
                    <CalendarIcon className="mr-2 h-4 w-4" />
                    {format(targetDate, 'PPP')}
                  </Button>
                </PopoverTrigger>
                <PopoverContent
                  sheetTitle={<Trans>Date</Trans>}
                  className="w-auto p-0 max-h-[70vh] overflow-y-auto"
                  modal
                >
                  <MonthYearCalendar
                    selected={targetDate}
                    onSelect={(date) => {
                      if (date) {
                        setTargetDate(date);
                        setDateOpen(false);
                      }
                    }}
                  />
                </PopoverContent>
              </Popover>

              <div className="space-y-2">
                <Label className="text-xs uppercase tracking-wider text-muted-foreground">
                  <Trans>Repeats</Trans>
                </Label>
                <Select
                  value={repeatsYearly ? '12' : 'never'}
                  onValueChange={(value) => setRepeatsYearly(value === '12')}
                >
                  <SelectTrigger
                    className="w-full min-w-0 sm:w-56"
                    data-testid="goal-repeat-select"
                  >
                    <SelectValue placeholder={t`Never`} />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="never">
                      <Trans>Never</Trans>
                    </SelectItem>
                    <SelectItem value="12">
                      <Trans>Every year</Trans>
                    </SelectItem>
                  </SelectContent>
                </Select>
                {repeatsYearly && cyclePreview && (
                  <p className="text-xs text-muted-foreground" data-testid="goal-cycle-preview">
                    <Trans>
                      Repeats yearly. Current cycle: {cyclePreview.rangeLabel} · this cycle&apos;s
                      target {format(cyclePreview.targetDate, 'PPP')}. Cycles are counted from the
                      target date; the goal amount applies to each cycle.
                    </Trans>
                  </p>
                )}
              </div>
            </div>
          )}

          {/* ── Periodic goals: start date + cadence ── */}
          {isPeriodic && (
            <div className="space-y-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label className="text-xs uppercase tracking-wider text-muted-foreground">
                    <Trans>Repeats every</Trans>
                  </Label>
                  <div className="flex flex-wrap items-center gap-2">
                    <Select
                      value={periodMode}
                      onValueChange={(value) => setPeriodMode(value as PeriodMode)}
                    >
                      <SelectTrigger className="w-full min-w-0" data-testid="goal-period-select">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="3">
                          <Trans>Quarter (3 months)</Trans>
                        </SelectItem>
                        <SelectItem value="6">
                          <Trans>6 months</Trans>
                        </SelectItem>
                        <SelectItem value="custom">
                          <Trans>N months…</Trans>
                        </SelectItem>
                      </SelectContent>
                    </Select>
                    {periodMode === 'custom' && (
                      <div className="flex items-center gap-2">
                        <Input
                          type="number"
                          inputMode="numeric"
                          min={MIN_GOAL_CYCLE_MONTHS}
                          max={MAX_GOAL_CYCLE_MONTHS}
                          step={1}
                          required
                          value={customCycleMonths}
                          onChange={(e) => setCustomCycleMonths(e.target.value)}
                          className="w-20"
                          aria-label={t`Repeat every N months`}
                          data-testid="goal-repeat-custom-input"
                        />
                        <span className="text-sm text-muted-foreground">
                          <Trans>months</Trans>
                        </span>
                      </div>
                    )}
                  </div>
                </div>
                <div className="space-y-2">
                  <Label className="text-xs uppercase tracking-wider text-muted-foreground">
                    <Trans>Starting</Trans>
                  </Label>
                  <Popover open={periodStartOpen} onOpenChange={setPeriodStartOpen}>
                    <PopoverTrigger asChild>
                      <Button
                        type="button"
                        variant="outline"
                        className="w-full justify-start text-left font-normal"
                        data-testid="goal-period-start"
                      >
                        <CalendarIcon className="mr-2 h-4 w-4" />
                        {format(periodStart, 'PPP')}
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent
                      sheetTitle={<Trans>Date</Trans>}
                      className="w-auto p-0 max-h-[70vh] overflow-y-auto"
                      modal
                    >
                      <MonthYearCalendar
                        selected={periodStart}
                        onSelect={(date) => {
                          if (date) {
                            setPeriodStart(date);
                            setPeriodStartOpen(false);
                          }
                        }}
                      />
                    </PopoverContent>
                  </Popover>
                </div>
              </div>
              {cycleMonthsValid && cyclePreview && (
                <p className="text-xs text-muted-foreground" data-testid="goal-cycle-preview">
                  <Trans>
                    Repeats {describeLocalizedGoalCycle(cycleMonths as number)} from{' '}
                    {format(periodStart, 'MMM yyyy')}. Current cycle: {cyclePreview.rangeLabel} ·
                    this cycle&apos;s target {format(cyclePreview.targetDate, 'PPP')}. The goal
                    amount applies to each cycle.
                  </Trans>
                </p>
              )}
            </div>
          )}

          {/* ── When it applies ── */}
          <GoalTimeframeFields
            goal={goal}
            timeframes={timeframes}
            viewedMonth={currentMonth}
            value={timeframe}
            onChange={setTimeframe}
            range={savedRange}
          />
          <GoalTimeframeNotices notices={timeframeNotices} formatter={formatter} />

          {/* ── Validation Errors ── */}
          {errors.length > 0 && (
            <div className="rounded-lg border border-destructive/50 bg-destructive/10 p-3 text-sm text-destructive">
              <div className="flex items-start gap-2">
                <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" />
                <ul className="list-disc list-inside">
                  {errors.map((error, idx) => (
                    <li key={idx}>{error}</li>
                  ))}
                </ul>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* ── Actions: pinned under the scrolling fields ──
          Phone: the primary action gets its own full-width row on top, Delete and
          Cancel share the row below (each takes a whole row if they don't fit side
          by side). sm+: one row, Delete at the start, Cancel + save at the end, and
          it wraps instead of clipping when long labels don't fit. A centered
          dialog, so no safe-area padding. */}
      <div
        className="flex shrink-0 flex-wrap items-center gap-2 border-t px-3 py-3 sm:px-6 sm:pb-4"
        data-testid="goal-form-actions"
      >
        {isEditing && onDelete && (
          <Button
            type="button"
            variant="destructive"
            size="sm"
            className="flex-auto max-sm:h-9 sm:mr-auto sm:flex-none"
            onClick={onDelete}
            disabled={isDeleting}
          >
            {isDeleting ? t`Deleting...` : t`Delete Goal`}
          </Button>
        )}
        <Button
          type="button"
          variant="ghost"
          className="flex-auto sm:ml-auto sm:flex-none"
          onClick={onCancel}
        >
          <Trans>Cancel</Trans>
        </Button>
        <Button
          type="submit"
          className="order-first h-auto min-h-9 basis-full whitespace-normal sm:order-none sm:h-9 sm:basis-auto sm:whitespace-nowrap"
          disabled={isSaving || isDeleting}
        >
          <Save className="h-4 w-4 mr-2" />
          {isSaving ? t`Saving...` : isEditing ? t`Update Goal` : t`Create Goal`}
        </Button>
      </div>
    </form>
  );
}
