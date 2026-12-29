import { format as dateFnsFormat, formatDistanceToNow as dateFnsDistance } from 'date-fns';
import { enGB } from 'date-fns/locale/en-GB';
import { getDateLocale, getLocaleTag } from '@shared/i18n';
import { chosenDateFieldOrder, getDatePreferences } from '@shared/lib/date-preferences';

/**
 * Patterns whose English field order would be wrong in other languages.
 * Routed through Intl so each locale decides its own order — German wants
 * "15. Aug. 2026", not the "Aug. 15, 2026" that a token pattern would force.
 */
const ORDERED: Record<string, Intl.DateTimeFormatOptions> = {
  'MMM d, yyyy': { month: 'short', day: 'numeric', year: 'numeric' },
  'MMM dd, yyyy': { month: 'short', day: 'numeric', year: 'numeric' },
  'MMMM d, yyyy': { month: 'long', day: 'numeric', year: 'numeric' },
  'MMMM dd, yyyy': { month: 'long', day: 'numeric', year: 'numeric' },
  'MMM d': { month: 'short', day: 'numeric' },
  'MMMM d': { month: 'long', day: 'numeric' },
  'MMM yyyy': { month: 'short', year: 'numeric' },
  'MMMM yyyy': { month: 'long', year: 'numeric' },
  'EEE, MMM d': { weekday: 'short', month: 'short', day: 'numeric' },
  'EEE, MMM d, yyyy': { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' },
  'EEEE, MMM d, yyyy': { weekday: 'long', month: 'short', day: 'numeric', year: 'numeric' },
};

/** Machine-readable formats — must stay stable regardless of language. */
const MACHINE = new Set(['yyyy-MM-dd', 'yyyy-MM', 'yyyy', 'yy', 'd', 'HH:mm', 'HH:mm:ss']);

function isEnglish(tag: string): boolean {
  return tag === 'en' || tag.startsWith('en-');
}

/**
 * Locale tag for written-out dates ("15 Dec 2026"). English is the one app
 * language whose default (en-US) puts the month first, so a day-first date
 * format switches it to British order and a month-first one keeps US order.
 * German, French, Spanish, Dutch and Swedish already write the day first. ISO
 * (year-first) keeps the language's order.
 */
export function getWrittenDateLocaleTag(): string {
  const tag = getLocaleTag();
  const order = chosenDateFieldOrder();
  if (!order || !isEnglish(tag)) return tag;
  if (order === 'dmy') return 'en-GB';
  if (order === 'mdy') return 'en-US';
  return tag;
}

/** date-fns locale matching {@link getWrittenDateLocaleTag}. */
function getWrittenDateFnsLocale() {
  const tag = getLocaleTag();
  if (isEnglish(tag) && chosenDateFieldOrder() === 'dmy') return enGB;
  return getDateLocale();
}

/** The language's short numeric date (24.11.2026, 11/24/2026, …). */
function localeNumericDate(date: Date | number): string {
  return new Intl.DateTimeFormat(getLocaleTag(), {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(date);
}

/**
 * A date as numbers in the user's date format (15/12/2026, 12/15/2026,
 * 2026-12-15, 15.12.2026). With the Automatic format, `automatic` renders it,
 * so each screen keeps what it showed before; by default the language's
 * short numeric date.
 */
export function formatNumericDate(
  date: Date | number,
  automatic: (date: Date | number) => string = localeNumericDate
): string {
  const { dateFormat } = getDatePreferences();
  if (dateFormat === 'auto') return automatic(date);
  return dateFnsFormat(date, dateFormat);
}

/**
 * {@link formatNumericDate} for screens that showed the browser's own short
 * date (`toLocaleDateString()`) before: Automatic keeps that.
 */
export function formatPlainDate(date: Date | number): string {
  return formatNumericDate(date, (d) => new Date(d).toLocaleDateString());
}

/**
 * A stored date key (YYYY-MM-DD) for display: as is with the Automatic
 * format (what lists and tables showed before), else in the chosen format.
 * Anything that isn't a date key is returned unchanged.
 */
export function formatDateKey(key: string | null | undefined): string {
  if (!key) return key ?? '';
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!match || getDatePreferences().dateFormat === 'auto') return key;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12);
  return formatNumericDate(date);
}

export function formatDate(date: Date | number, pattern: string): string {
  if (MACHINE.has(pattern)) return dateFnsFormat(date, pattern);

  // 'P' is date-fns' short numeric date: follow the chosen order.
  if (pattern === 'P' && getDatePreferences().dateFormat !== 'auto') {
    return formatNumericDate(date);
  }

  const intlOptions = ORDERED[pattern];
  if (intlOptions) {
    return new Intl.DateTimeFormat(getWrittenDateLocaleTag(), intlOptions).format(date);
  }

  return dateFnsFormat(date, pattern, { locale: getWrittenDateFnsLocale() });
}

export function formatRelativeToNow(
  date: Date | number,
  options?: { addSuffix?: boolean }
): string {
  return dateFnsDistance(date, { ...options, locale: getDateLocale() });
}
