import { activateLocale, i18n, LANGUAGE_PREFERENCE_KEY } from '@shared/i18n';
import type { SyncedPreference } from '@shared/lib/synced-state';
import {
  DATE_FORMAT_PREFERENCE_KEY,
  TIME_ZONE_PREFERENCE_KEY,
  getDatePreferences,
  hasStoredDateFormat,
  hasStoredTimeZone,
  isDateFormatPreference,
  isTimeZonePreference,
  setDateFormatPreference,
  setTimeZonePreference,
  type DateFormatPreference,
  type TimeZonePreference,
} from '@shared/lib/date-preferences';
import {
  getStoredLocale,
  isSupportedLocale,
  type SupportedLocale,
} from '@shared/runtime/locale-preference';
import {
  BUDGET_TARGET_COLUMN_KEY,
  BUDGET_TARGET_COLUMN_PREFERENCE,
  KEYPAD_LAYOUT_KEY,
  KEYPAD_LAYOUT_PREFERENCE,
  isKeypadLayout,
  useUiStore,
  type KeypadLayout,
} from '@shared/store/useUiStore';

/** Explicit = the user picked it in settings (stored); otherwise the browser's language. */
export const languagePreference: SyncedPreference<SupportedLocale> = {
  key: LANGUAGE_PREFERENCE_KEY,
  readLocal: () => {
    const stored = getStoredLocale();
    return {
      value: stored ?? (isSupportedLocale(i18n.locale) ? i18n.locale : 'en'),
      explicit: stored !== null,
    };
  },
  isValid: isSupportedLocale,
  apply: (locale) => activateLocale(locale),
};

/** Explicit = the cache key is present ('1' or '0'); absent is the default (hidden). */
export const budgetTargetColumnPreference: SyncedPreference<boolean> = {
  key: BUDGET_TARGET_COLUMN_PREFERENCE,
  readLocal: () => {
    let explicit = false;
    try {
      explicit = localStorage.getItem(BUDGET_TARGET_COLUMN_KEY) !== null;
    } catch {
      /* storage blocked: treat as default */
    }
    return { value: useUiStore.getState().showBudgetTargetColumn, explicit };
  },
  isValid: (value): value is boolean => typeof value === 'boolean',
  apply: (show) => useUiStore.getState().setShowBudgetTargetColumn(show),
};

/** Explicit = the user picked a date format on this device (cached); else Automatic. */
export const dateFormatPreference: SyncedPreference<DateFormatPreference> = {
  key: DATE_FORMAT_PREFERENCE_KEY,
  readLocal: () => ({ value: getDatePreferences().dateFormat, explicit: hasStoredDateFormat() }),
  isValid: isDateFormatPreference,
  apply: (value) => setDateFormatPreference(value),
};

/** Explicit = the user picked a time zone on this device (cached); else the device's. */
export const timeZonePreference: SyncedPreference<TimeZonePreference> = {
  key: TIME_ZONE_PREFERENCE_KEY,
  readLocal: () => ({ value: getDatePreferences().timeZone, explicit: hasStoredTimeZone() }),
  isValid: isTimeZonePreference,
  apply: (value) => setTimeZonePreference(value),
};

/** Explicit = the user picked a number pad layout on this device (cached); else calculator. */
export const keypadLayoutPreference: SyncedPreference<KeypadLayout> = {
  key: KEYPAD_LAYOUT_PREFERENCE,
  readLocal: () => {
    let explicit = false;
    try {
      explicit = localStorage.getItem(KEYPAD_LAYOUT_KEY) !== null;
    } catch {
      /* storage blocked: treat as default */
    }
    return { value: useUiStore.getState().keypadLayout, explicit };
  },
  isValid: isKeypadLayout,
  apply: (layout) => useUiStore.getState().setKeypadLayout(layout),
};
