import type { MessageDescriptor } from '@lingui/core';
import { msg, t, plural } from '@lingui/core/macro';
import { format } from 'date-fns';
import type { MilliUnits, RecurringSchedule, RecurringSplitLine } from '@budgero/core/browser';
import type { TransactionFormInitialValues } from '@features/transactions/api/useTransactionForm';
import { today } from '@shared/lib/date-preferences';
import type { SplitLine } from '../form';
import { newSplitLine } from '../form/split-lines';

export type RecurringEndMode = 'never' | 'date' | 'count';

export interface RecurringFormSettings {
  frequency: string;
  endMode: RecurringEndMode;
  endDate: string;
  occurrenceCount: string;
  notifyDaysBefore: string;
  active: boolean;
}

export interface RecurringTransactionFormInitialValues {
  name?: string;
  memo?: string;
  amount?: MilliUnits;
  direction?: 'inflow' | 'outflow';
  accountId?: number | null;
  toAccountId?: number | null;
  /** Display name only; categoryId decides which category is meant. */
  categoryName?: string;
  categoryId?: number | null;
  splits?: RecurringSplitLine[] | null;
  schedule?: RecurringSchedule;
  notifyDaysBefore?: number;
  active?: boolean;
}

export interface RecurringTransactionFormSubmit {
  name: string;
  memo: string;
  amount: MilliUnits;
  direction: 'inflow' | 'outflow';
  accountId: number | null;
  toAccountId: number | null;
  categoryId: number | null;
  /** Null when the template is not split. */
  splits: RecurringSplitLine[] | null;
  schedule: RecurringSchedule;
  notifyDaysBefore: number;
  active: boolean;
}

export const FREQUENCY_OPTIONS: { value: string; label: MessageDescriptor }[] = [
  { value: 'day:1', label: msg`Daily` },
  { value: 'week:1', label: msg`Weekly` },
  { value: 'week:2', label: msg`Every 2 weeks` },
  { value: 'month:1', label: msg`Monthly` },
  { value: 'month:2', label: msg`Every 2 months` },
  { value: 'month:3', label: msg`Quarterly` },
  { value: 'month:6', label: msg`Every 6 months` },
  { value: 'year:1', label: msg`Yearly` },
];

export function dateKeyToLocalDate(value?: string | null): Date | null {
  if (!value) return null;
  const [year, month, day] = value.split('-').map(Number);
  if (!year || !month || !day) return null;
  const date = new Date(year, month - 1, day);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function scheduleToFrequency(schedule: RecurringSchedule): string {
  return `${schedule.intervalUnit}:${schedule.intervalCount ?? 1}`;
}

export type RecurringIntervalUnitValue = RecurringSchedule['intervalUnit'];

export const INTERVAL_UNITS: RecurringIntervalUnitValue[] = ['day', 'week', 'month', 'year'];

/** Largest count the custom cadence accepts (999 years is already more than enough). */
export const MAX_INTERVAL_COUNT = 999;

/** Sentinel Select value for the "Custom" cadence choice. */
export const CUSTOM_FREQUENCY = 'custom';

export function parseFrequency(value: string): { unit: RecurringIntervalUnitValue; count: number } {
  const [unitRaw, countRaw] = value.split(':');
  const unit = INTERVAL_UNITS.includes(unitRaw as RecurringIntervalUnitValue)
    ? (unitRaw as RecurringIntervalUnitValue)
    : 'month';
  const count = Math.trunc(Number(countRaw || '1'));
  return { unit, count: Number.isFinite(count) && count > 0 ? count : 1 };
}

export function toFrequency(unit: RecurringIntervalUnitValue, count: number): string {
  return `${unit}:${Math.min(MAX_INTERVAL_COUNT, Math.max(1, Math.trunc(count) || 1))}`;
}

export function isPresetFrequency(value: string): boolean {
  return FREQUENCY_OPTIONS.some((option) => option.value === value);
}

/** Plural unit name for the custom cadence row ("Every 4 [weeks]"). */
export function intervalUnitLabel(unit: RecurringIntervalUnitValue, count: number): string {
  switch (unit) {
    case 'day':
      return plural(count, { one: 'day', other: 'days' });
    case 'week':
      return plural(count, { one: 'week', other: 'weeks' });
    case 'month':
      return plural(count, { one: 'month', other: 'months' });
    default:
      return plural(count, { one: 'year', other: 'years' });
  }
}

/** Display label for any cadence: the preset name, else "Every # weeks". */
export function frequencyLabel(value: string): string {
  const preset = FREQUENCY_OPTIONS.find((option) => option.value === value);
  if (preset) return t(preset.label);
  const { unit, count } = parseFrequency(value);
  return unit === 'day'
    ? plural(count, { one: 'Every # day', other: 'Every # days' })
    : unit === 'week'
      ? plural(count, { one: 'Every # week', other: 'Every # weeks' })
      : unit === 'month'
        ? plural(count, { one: 'Every # month', other: 'Every # months' })
        : plural(count, { one: 'Every # year', other: 'Every # years' });
}

/** Cadence choices for the Select: the presets plus "Custom". */
export function frequencyOptions(): { value: string; label: string }[] {
  return [
    ...FREQUENCY_OPTIONS.map((option) => ({ value: option.value, label: t(option.label) })),
    { value: CUSTOM_FREQUENCY, label: t`Custom` },
  ];
}

export function createRecurringFormSettings(
  initial?: RecurringTransactionFormInitialValues
): RecurringFormSettings {
  const schedule = initial?.schedule;
  return {
    frequency: schedule ? scheduleToFrequency(schedule) : 'month:1',
    endMode: schedule?.occurrenceCount ? 'count' : schedule?.endDate ? 'date' : 'never',
    endDate: schedule?.endDate ?? '',
    occurrenceCount: schedule?.occurrenceCount ? String(schedule.occurrenceCount) : '',
    notifyDaysBefore: String(initial?.notifyDaysBefore ?? 0),
    active: initial?.active ?? true,
  };
}

export function recurringInitialToTransactionValues(
  initial?: RecurringTransactionFormInitialValues
): TransactionFormInitialValues | undefined {
  if (!initial) return undefined;
  return {
    transactionType: initial.toAccountId != null ? 'transfer' : (initial.direction ?? 'outflow'),
    transactionDate: dateKeyToLocalDate(initial.schedule?.startDate) ?? today(),
    selectedCategory: initial.categoryName ?? '',
    selectedCategoryId: initial.categoryName ? (initial.categoryId ?? null) : null,
    memo: initial.memo ?? '',
    payee: initial.name ?? '',
    amount: initial.amount ?? null,
    selectedFromAccount: initial.accountId != null ? String(initial.accountId) : '',
    selectedToAccount: initial.toAccountId != null ? String(initial.toAccountId) : '',
    rememberLast: false,
  };
}

/** A template's split lines as split editor lines (non-transfer templates only). */
export function recurringInitialSplitLines(
  initial?: RecurringTransactionFormInitialValues
): SplitLine[] | undefined {
  if (!initial?.splits?.length || initial.toAccountId != null) return undefined;
  return initial.splits.map((line) => ({
    ...newSplitLine(),
    categoryId: line.categoryId,
    transferAccountId: line.transferAccountId,
    memo: line.memo,
    payee: line.payee,
    inflow: line.inflow,
    outflow: line.outflow,
  }));
}

export function buildRecurringSchedule(
  firstOccurrence: Date | null,
  settings: RecurringFormSettings
): RecurringSchedule {
  const { unit, count } = parseFrequency(settings.frequency);
  const occurrenceCount = Math.trunc(Number(settings.occurrenceCount));
  return {
    startDate: format(firstOccurrence ?? today(), 'yyyy-MM-dd'),
    intervalUnit: unit,
    intervalCount: count,
    endDate: settings.endMode === 'date' && settings.endDate ? settings.endDate : null,
    occurrenceCount: settings.endMode === 'count' && occurrenceCount > 0 ? occurrenceCount : null,
  };
}

export function isRecurringEndConditionValid(settings: RecurringFormSettings): boolean {
  return (
    settings.endMode === 'never' ||
    (settings.endMode === 'date' && Boolean(settings.endDate)) ||
    (settings.endMode === 'count' && Math.trunc(Number(settings.occurrenceCount)) > 0)
  );
}
