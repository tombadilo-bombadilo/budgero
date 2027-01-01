import type { RecurringIntervalUnit, RecurringTransaction } from '@budgero/core/browser';
import { formatRecurringAmount } from '../components/format-recurring-amount';

const FREQ_BY_UNIT: Record<RecurringIntervalUnit, string> = {
  day: 'DAILY',
  week: 'WEEKLY',
  month: 'MONTHLY',
  year: 'YEARLY',
};

const ICS_WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'] as const;
const utf8Encoder = new TextEncoder();

export interface RecurringIcsItem {
  template: RecurringTransaction;
  accountName: string;
  toAccountName?: string;
  categoryName?: string;
  accountLocalizer: { format: (n: number) => string };
}

function removeNonWidthInvisibleCharsFromIcsText(value: string): string {
  // Keep \u200D (ZWJ) and \uFE0F (VS16) so compound/emoji sequences stay intact.
  const ZERO_WIDTH_RE = /[\u200B\u200C\u2060\u180E]/g;
  return value.replace(ZERO_WIDTH_RE, '');
}

/// Collapses runs of horizontal whitespace (spaces, tabs, etc)
///  except \r and \n) into a single space.
function replaceWhiteSpacesFromIcsText(value: string): string {
  return value.replace(/[^\S\r\n]+/g, ' ');
}

function trimsLeadingAndTrailingIcsText(value: string): string {
  return value.replace(/^ +| +$/gm, '');
}

const sanitizers = [
  removeNonWidthInvisibleCharsFromIcsText,
  replaceWhiteSpacesFromIcsText,
  trimsLeadingAndTrailingIcsText,
];

function sanitizeIcsText(value: string): string {
  return sanitizers.reduce((acc, fn) => fn(acc), value);
}

/// Escapes RFC 5545 reserved syntax characters.
/// It turns \, ;, ,, and real newlines into \\, \;, \,, and \n
/// so the .ics parser treats them as literal text inside a
/// field instead of delimiters or line breaks.
function escapeIcsText(value: string): string {
  return sanitizeIcsText(value)
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n');
}

/**
 * Folds an iCalendar content line to at most 75 UTF-8 octets per RFC 5545 §3.1
 * without splitting multi-byte characters or backslash escape sequences (\n, \,, \;, \\).
 */
function foldIcsLine(line: string): string {
  const MAX_LINE_OCTETS = 75;

  if (utf8Encoder.encode(line).length <= MAX_LINE_OCTETS) {
    return line;
  }

  // Group backslash escape pairs as indivisible tokens so a fold never leaves
  // a dangling '\' at the end of a physical line.
  const chars = Array.from(line);
  const tokens: string[] = [];
  for (let i = 0; i < chars.length; i++) {
    if (chars[i] === '\\' && i + 1 < chars.length) {
      tokens.push(chars[i] + chars[i + 1]);
      i++;
    } else {
      tokens.push(chars[i]);
    }
  }

  const folded: string[] = [];
  let current = '';
  let currentBytes = 0;
  let limit = MAX_LINE_OCTETS;

  for (const token of tokens) {
    const tokenBytes = utf8Encoder.encode(token).length;
    if (current.length > 0 && currentBytes + tokenBytes > limit) {
      folded.push(current);
      current = token;
      currentBytes = tokenBytes;
      limit = MAX_LINE_OCTETS - 1; // Leading space on continuation lines takes 1 octet.
    } else {
      current += token;
      currentBytes += tokenBytes;
    }
  }

  if (current.length > 0) {
    folded.push(current);
  }

  return folded.join('\r\n ');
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
  const interval = schedule.intervalCount;
  if (interval != null && Number.isInteger(interval) && interval > 1) {
    parts.push(`INTERVAL=${interval}`);
  }

  if (schedule.intervalUnit === 'week' && schedule.metadata?.weekdays?.length) {
    const seen = new Set<number>();
    const byDay: string[] = [];
    for (const day of schedule.metadata.weekdays) {
      if (Number.isInteger(day) && day >= 0 && day <= 6 && !seen.has(day)) {
        seen.add(day);
        byDay.push(ICS_WEEKDAYS[day]);
      }
    }
    if (byDay.length) parts.push(`BYDAY=${byDay.join(',')}`);
  }

  // RFC 5545 forbids combining UNTIL and COUNT in the same RRULE.
  const startDate = toIcsDate(schedule.startDate);
  if (schedule.endDate) {
    const untilDate = toIcsDate(schedule.endDate);
    if (/^\d{8}$/.test(untilDate) && untilDate >= startDate) {
      parts.push(`UNTIL=${untilDate}`);
    }
  } else if (
    schedule.occurrenceCount != null &&
    Number.isInteger(schedule.occurrenceCount) &&
    schedule.occurrenceCount > 0
  ) {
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
    'END:VEVENT',
  ];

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

  lines.push('END:VCALENDAR');
  return `${lines.map(foldIcsLine).join('\r\n')}\r\n`;
}

/// Google Calendar fails to import files with more than ~29 events
/// Configuring 25 here to be on the safe side
export const MAX_ICS_EVENTS_PER_FILE = 25;

export interface RecurringIcsFile {
  filename: string;
  content: string;
}

/**
 * Splits recurring items into one or more .ics files with at most
 * MAX_ICS_EVENTS_PER_FILE events each (Google Calendar's import limit).
 */
export function buildRecurringIcsFiles(
  items: RecurringIcsItem[],
  options: {
    baseFilename?: string;
    maxEventsPerFile?: number;
    calendarName?: string;
    now?: Date;
  } = {}
): RecurringIcsFile[] {
  const maxEvents = options.maxEventsPerFile ?? MAX_ICS_EVENTS_PER_FILE;
  const baseFilename = (options.baseFilename ?? 'budgero-recurring-transactions').replace(
    /\.ics$/i,
    ''
  );
  const files: RecurringIcsFile[] = [];

  for (let i = 0; i < items.length; i += maxEvents) {
    const chunk = items.slice(i, i + maxEvents);
    const part = files.length + 1;
    const isSingleFile = items.length <= maxEvents;
    files.push({
      filename: isSingleFile ? `${baseFilename}.ics` : `${baseFilename}-${part}.ics`,
      content: buildRecurringIcs(chunk, options),
    });
  }

  return files;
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
