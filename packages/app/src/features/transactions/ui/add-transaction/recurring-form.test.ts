import { describe, expect, it } from 'vitest';
import {
  CUSTOM_FREQUENCY,
  buildRecurringSchedule,
  createRecurringFormSettings,
  frequencyLabel,
  frequencyOptions,
  isPresetFrequency,
  parseFrequency,
  toFrequency,
  isRecurringEndConditionValid,
  recurringInitialToTransactionValues,
} from './recurring-form';

describe('recurring transaction form helpers', () => {
  it('maps the template name to Payee and its start date to the transaction date', () => {
    const values = recurringInitialToTransactionValues({
      name: 'Power company',
      accountId: 3,
      categoryName: 'Utilities',
      schedule: {
        startDate: '2026-08-30',
        intervalUnit: 'month',
        intervalCount: 3,
      },
    });

    expect(values).toMatchObject({
      payee: 'Power company',
      selectedFromAccount: '3',
      selectedCategory: 'Utilities',
      transactionType: 'outflow',
    });
    expect(values?.transactionDate).toEqual(new Date(2026, 7, 30));
  });

  it('preserves quarterly cadence and count end conditions', () => {
    const settings = createRecurringFormSettings({
      schedule: {
        startDate: '2026-08-30',
        intervalUnit: 'month',
        intervalCount: 3,
        occurrenceCount: 12,
      },
    });

    expect(settings.frequency).toBe('month:3');
    expect(settings.endMode).toBe('count');
    expect(isRecurringEndConditionValid(settings)).toBe(true);
    expect(buildRecurringSchedule(new Date(2026, 7, 30), settings)).toEqual({
      startDate: '2026-08-30',
      intervalUnit: 'month',
      intervalCount: 3,
      endDate: null,
      occurrenceCount: 12,
    });
  });

  it('rejects an incomplete occurrence-count end condition', () => {
    const settings = createRecurringFormSettings();
    settings.endMode = 'count';
    settings.occurrenceCount = '';

    expect(isRecurringEndConditionValid(settings)).toBe(false);
  });

  it('keeps a custom every-4-weeks cadence from settings to schedule', () => {
    const settings = createRecurringFormSettings({
      schedule: { startDate: '2026-12-01', intervalUnit: 'week', intervalCount: 4 },
    });

    expect(settings.frequency).toBe('week:4');
    expect(isPresetFrequency(settings.frequency)).toBe(false);
    expect(buildRecurringSchedule(new Date(2026, 11, 1), settings)).toMatchObject({
      intervalUnit: 'week',
      intervalCount: 4,
    });
  });

  it('labels presets by name and custom cadences as "Every # unit"', () => {
    expect(frequencyLabel('week:2')).toBe('Every 2 weeks');
    expect(frequencyLabel('month:3')).toBe('Quarterly');
    expect(frequencyLabel('week:4')).toBe('Every 4 weeks');
    expect(frequencyLabel('day:10')).toBe('Every 10 days');
    expect(frequencyLabel('month:18')).toBe('Every 18 months');
    expect(frequencyLabel('year:2')).toBe('Every 2 years');
  });

  it('offers Custom after the presets', () => {
    const options = frequencyOptions();
    expect(options.at(-1)).toEqual({ value: CUSTOM_FREQUENCY, label: 'Custom' });
    expect(options.map((option) => option.value)).toContain('week:2');
  });

  it('parses and clamps cadence values', () => {
    expect(parseFrequency('week:4')).toEqual({ unit: 'week', count: 4 });
    expect(parseFrequency('bogus:0')).toEqual({ unit: 'month', count: 1 });
    expect(toFrequency('day', 0)).toBe('day:1');
    expect(toFrequency('day', 5000)).toBe('day:999');
    expect(toFrequency('week', 4.7)).toBe('week:4');
  });
});
