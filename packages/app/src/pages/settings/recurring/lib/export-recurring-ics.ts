import type { RecurringIntervalUnit, RecurringTransaction } from '@budgero/core/browser';
import { formatRecurringAmount } from '../components/format-recurring-amount';

const FREQ_BY_UNIT: Record<RecurringIntervalUnit, string> = {
  day: 'DAILY',
  week: 'WEEKLY',
  month: 'MONTHLY',
  year: 'YEARLY',
};

const ICS_WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'] as const;

export interface RecurringIcsItem {
  template: RecurringTransaction;
  accountName: string;
  toAccountName?: string;
  categoryName?: string;
  accountLocalizer: { format: (n: number) => string };
}

function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r?\n/g, '\\n');
}

/** Converts YYYY-MM-DD (or ISO timestamp starting with it) to YYYYMMDD. */
function toIcsDate(dateKey: string): string {
  return dateKey.slice(0, 10).replace(/-/g, '');
}

/** Adds one calendar day to a YYYY-MM-DD string and returns YYYYMMDD. */
function nextIcsDate(dateKey: string): string {
  const [year, month, day] = dateKey.slice(0, 10).split('-').map(Number);
  const next = new Date(Date.UTC(year, month - 1, day + 1));
  const y = String(next.getUTCFullYear()).padStart(4, '0');
  const m = String(next.getUTCMonth() + 1).padStart(2, '0');
  const d = String(next.getUTCDate()).padStart(2, '0');
  return `${y}${m}${d}`;
}

function buildRRule(schedule: RecurringTransaction['schedule']): string {
  const parts: string[] = [`FREQ=${FREQ_BY_UNIT[schedule.intervalUnit]}`];
  const interval = schedule.intervalCount ?? 1;
  if (interval > 1) parts.push(`INTERVAL=${interval}`);

  if (schedule.intervalUnit === 'week' && schedule.metadata?.weekdays?.length) {
    const byDay = schedule.metadata.weekdays
      .filter((day) => day >= 0 && day <= 6)
      .map((day) => ICS_WEEKDAYS[day]);
    if (byDay.length) parts.push(`BYDAY=${byDay.join(',')}`);
  }

  // RFC 5545 forbids combining UNTIL and COUNT in the same RRULE.
  if (schedule.endDate) {
    parts.push(`UNTIL=${toIcsDate(schedule.endDate)}`);
  } else if (schedule.occurrenceCount != null && schedule.occurrenceCount > 0) {
    parts.push(`COUNT=${schedule.occurrenceCount}`);
  }

  return `RRULE:${parts.join(';')}`;
}

function buildEventLines(item: RecurringIcsItem, dtstamp: string): string[] {
  const { template, accountName, toAccountName, categoryName, accountLocalizer } = item;
  const amountDisplay = formatRecurringAmount(template, accountLocalizer);
  const summary = `${template.name} (${amountDisplay})`;
  const destination = template.toAccountId != null ? toAccountName : categoryName;

  const descriptionParts: string[] = [`Amount: ${amountDisplay}`];
  if (destination) {
    descriptionParts.push(`Account: ${accountName} -> ${destination}`);
  } else {
    descriptionParts.push(`Account: ${accountName}`);
  }
  if (template.memo && template.memo !== template.name) {
    descriptionParts.push(`Memo: ${template.memo}`);
  }
  if (!template.active) {
    descriptionParts.push('Status: Paused');
  }

  const lines: string[] = [
    'BEGIN:VEVENT',
    `UID:budgero-recurring-${template.budgetId}-${template.id}@budgero.app`,
    `DTSTAMP:${dtstamp}`,
    `DTSTART;VALUE=DATE:${toIcsDate(template.schedule.startDate)}`,
    `DTEND;VALUE=DATE:${nextIcsDate(template.schedule.startDate)}`,
    buildRRule(template.schedule),
    `SUMMARY:Payment: ${escapeIcsText(summary)}`,
    `DESCRIPTION:${escapeIcsText(descriptionParts.join('\n'))}`,
    'TRANSP:TRANSPARENT',
  ];

  const notifyDays = template.notifyDaysBefore ?? 0;
  if (notifyDays > 0) {
    lines.push(
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      `DESCRIPTION:${escapeIcsText(summary)}`,
      `TRIGGER:-P${notifyDays}D`,
      'END:VALARM'
    );
  }

  lines.push('END:VEVENT');
  return lines;
}

function formatDtStamp(now: Date): string {
  return now
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '');
}

/** Builds an RFC 5545 iCalendar string compatible with Google Calendar import. */
export function buildRecurringIcs(
  items: RecurringIcsItem[],
  options: { calendarName?: string; now?: Date } = {}
): string {
  const dtstamp = formatDtStamp(options.now ?? new Date());
  const calendarName = options.calendarName ?? 'Budgero Recurring Transactions';

  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Budgero//Recurring Transactions//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeIcsText(calendarName)}`,
  ];

  for (const item of items) {
    lines.push(...buildEventLines(item, dtstamp));
  }

  lines.push('END:VCALENDAR', '');
  return lines.join('\r\n');
}

export function slugifyIcsFilename(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `${slug || 'recurring-transaction'}.ics`;
}

export function downloadIcsFile(content: string, filename: string): void {
  const blob = new Blob([content], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}
