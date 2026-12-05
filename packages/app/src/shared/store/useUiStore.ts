import { create } from 'zustand';
import {
  currencyDisplayFor,
  getFormatOptionFromLabel,
  numberFormatForSettings,
  type FormatSettings,
} from '@shared/lib/number-format';
import type { Account, Budget, Category } from '@budgero/core/browser';
import { getCurrencyInfo, isCryptoCurrency, MILLIS_PER_UNIT } from '@budgero/core/browser';
import { DateRange } from 'react-day-picker';
import { subDays } from 'date-fns';
import { persistUserPreferencesPatch } from '@shared/lib/user-preferences-sync';
import { saveSyncedPreference } from '@shared/lib/synced-state/synced-preferences';
import { getMonthKey } from '@shared/lib/date-utils';
import {
  applyTextSize,
  isTextSize,
  TEXT_SIZE_STORAGE_KEY,
  type TextSize,
} from '@shared/lib/text-size/text-size';

export function buildCurrencyLocalizer(
  currency: string,
  number_format: string
): Intl.NumberFormat | null {
  const settings = getFormatOptionFromLabel(number_format);
  if (!settings) {
    return null;
  }
  if (isCryptoCurrency(currency)) {
    return buildCryptoLocalizer(currency, settings);
  }
  try {
    return numberFormatForSettings(settings, {
      style: 'currency',
      currency,
      currencyDisplay: currencyDisplayFor(currency),
      minimumFractionDigits: settings.fractionDigits,
      maximumFractionDigits: settings.fractionDigits,
      useGrouping: settings.useGrouping,
    });
  } catch {
    // Non-ISO code Intl refuses: plain decimal formatting with a code suffix.
    const base = numberFormatForSettings(settings, {
      minimumFractionDigits: settings.fractionDigits,
      maximumFractionDigits: settings.fractionDigits,
      useGrouping: settings.useGrouping,
    });
    return {
      format: (value: number) => `${base.format(value)} ${currency.toUpperCase()}`,
      resolvedOptions: () => base.resolvedOptions(),
      formatToParts: (value?: number) => base.formatToParts(value ?? 0),
    } as Intl.NumberFormat;
  }
}

/**
 * Crypto amounts are stored at sat scale (1e8/unit) but every display path
 * divides stored integers by 1000 (the milliunit convention) before calling
 * the localizer. This localizer absorbs the residual scale factor so all existing
 * native-amount call sites render crypto correctly without changes.
 */
function buildCryptoLocalizer(currency: string, settings: FormatSettings): Intl.NumberFormat {
  const info = getCurrencyInfo(currency);
  const residualScale = info.scale / MILLIS_PER_UNIT;
  const base = numberFormatForSettings(settings, {
    minimumFractionDigits: 0,
    maximumFractionDigits: info.displayDecimals,
    useGrouping: settings.useGrouping,
  });
  return {
    format: (value: number) => `${base.format(value / residualScale)} ${info.code}`,
    resolvedOptions: () => base.resolvedOptions(),
    formatToParts: (value?: number) => base.formatToParts((value ?? 0) / residualScale),
  } as Intl.NumberFormat;
}

export type RangeOption = 'last-30' | 'last-month' | 'last-60' | 'last-90' | 'ytd' | 'custom';

export type HomePageOption = 'dashboard' | 'planning' | 'accounts' | 'analytics';
export type ClassicFontId =
  | 'fira-code'
  | 'montserrat'
  | 'exo-2'
  | 'azeret'
  | 'inter'
  | 'roboto'
  | 'poppins'
  | 'ibm-plex-mono';

export type DesktopBudgetLayout = 'cards' | 'compact' | 'table';
export type MobileBudgetLayout = 'cards' | 'compact' | 'table' | 'tight';

const CLASSIC_FONT_STORAGE_KEY = 'budgero:classic-font';
const DESKTOP_LAYOUT_STORAGE_KEY = 'budgero:desktop-budget-layout';
const LEGACY_COMPACT_LAYOUT_KEY = 'budgero:compact-desktop-table';
const COMPACT_MOBILE_LAYOUT_KEY = 'budgero:compact-mobile-layout';
const MOBILE_BUDGET_LAYOUT_KEY = 'budgero:mobile-budget-layout';
const LEGACY_COMPACT_MOBILE_TABLE_KEY = 'budgero:compact-mobile-table';
const HOME_PAGE_STORAGE_KEY = 'budgero:home-page';
/** '1' = keep the desktop sidebar pinned on narrower screens (this device only). */
export const SIDEBAR_PINNED_STORAGE_KEY = 'budgero:sidebar-pinned';
/**
 * Cache of the synced `budgetTargetColumn` preference (user scope, see
 * synced-preferences.ts): '1' shown, '0' hidden by the user, absent = default
 * (hidden, never written up).
 */
export const BUDGET_TARGET_COLUMN_KEY = 'budgero:budget-target-column';
export const BUDGET_TARGET_COLUMN_PREFERENCE = 'budgetTargetColumn';
/** Planning side panel beside the table: '1' shown (default), '0' hidden. Per device. */
const PLANNING_PANEL_KEY = 'budgero:planning-panel-open';

/**
 * Read a persisted UI preference. `validate` maps the raw stored string to a
 * value (returning undefined to fall back) and may encapsulate legacy-key
 * migrations. Falls back on SSR and storage errors.
 */
function readStoredPref<T>(
  key: string,
  validate: (stored: string | null) => T | undefined,
  fallback: T
): T {
  if (typeof window === 'undefined') return fallback;
  try {
    const value = validate(window.localStorage.getItem(key));
    return value === undefined ? fallback : value;
  } catch {
    return fallback;
  }
}

/** Persist a UI preference; `null` clears the key. Storage errors are ignored. */
function writeStoredPref(key: string, value: string | null) {
  if (typeof window === 'undefined') return;
  try {
    if (value === null) {
      window.localStorage.removeItem(key);
    } else {
      window.localStorage.setItem(key, value);
    }
  } catch {
    // storage may be unavailable; ignore
  }
}

function isClassicFontId(value: unknown): value is ClassicFontId {
  return (
    value === 'fira-code' ||
    value === 'montserrat' ||
    value === 'exo-2' ||
    value === 'azeret' ||
    value === 'inter' ||
    value === 'roboto' ||
    value === 'poppins' ||
    value === 'ibm-plex-mono'
  );
}

function applyClassicFont(font: ClassicFontId) {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  if (font === 'poppins') {
    root.removeAttribute('data-classic-font');
  } else {
    root.setAttribute('data-classic-font', font);
  }
}

interface UiState {
  currentMonth: string;
  setCurrentMonth: (month: string) => void;

  commandPaletteOpen: boolean;
  setCommandPaletteOpen: (open: boolean) => void;
  toggleCommandPalette: () => void;

  selectedTransactionId: number | null;
  setSelectedTransactionId: (id: number | null) => void;

  rowSelection: Record<number, boolean>;
  setRowSelection: (sel: Record<number, boolean>) => void;

  pagination: { pageIndex: number; pageSize: number };
  setPagination: (p: { pageIndex: number; pageSize: number }) => void;

  isBudgetImporting: boolean;
  setIsBudgetImporting: (open: boolean) => void;

  globalLocalizer: Intl.NumberFormat;
  accountLocalizer: Intl.NumberFormat;
  setGlobalLocalizer: (currency: string, number_format: string) => void;
  setAccountLocalizer: (currency: string, number_format: string) => void;

  selectedBudget: Budget | null;
  setSelectedBudget: (budget: Budget | null) => void;

  selectedAccount: Account | null;
  setSelectedAccount: (account: Account | null) => void;

  selectedCategories: Category[];
  setSelectedCategories: (categories: Category[]) => void;
  lastSelectedCategoryId: number | null;
  setLastSelectedCategoryId: (id: number | null) => void;

  homePage: HomePageOption;
  setHomePage: (page: HomePageOption) => void;

  // Focus a budget category in the table
  focusCategoryId: number | null;
  setFocusCategoryId: (id: number | null) => void;

  highlightAddCategoryGroupId: number | null;
  setHighlightAddCategoryGroupId: (id: number | null) => void;

  highlightGoalCategoryId: number | null;
  setHighlightGoalCategoryId: (id: number | null) => void;

  highlightAssignmentCategoryId: number | null;
  setHighlightAssignmentCategoryId: (id: number | null) => void;

  classicFont: ClassicFontId;
  setClassicFont: (font: ClassicFontId) => void;

  // App-wide text size (per device, see text-size.ts)
  textSize: TextSize;
  setTextSize: (size: TextSize) => void;

  // Desktop sidebar stays pinned below the slide-out breakpoint (per device)
  sidebarPinned: boolean;
  setSidebarPinned: (pinned: boolean) => void;

  desktopBudgetLayout: DesktopBudgetLayout;
  setDesktopBudgetLayout: (value: DesktopBudgetLayout) => void;

  // Compact mobile layout (header only)
  compactMobileLayout: boolean;
  setCompactMobileLayout: (value: boolean) => void;

  mobileBudgetLayout: MobileBudgetLayout;
  setMobileBudgetLayout: (value: MobileBudgetLayout) => void;

  // Date range for charts
  dateRange: DateRange | undefined;
  setDateRange: (range: DateRange | undefined) => void;
  rangeOption: RangeOption;
  setRangeOption: (option: RangeOption) => void;
  transactionCurrencyDisplay: 'budget' | 'account';
  setTransactionCurrencyDisplay: (display: 'budget' | 'account') => void;

  currencyConversion: {
    isActive: boolean;
    message: string;
    progress?: { current: number; total: number };
    error?: string;
  };
  setCurrencyConversion: (state: Partial<UiState['currencyConversion']>) => void;
  resetCurrencyConversion: () => void;
  pendingImportFile: File | null;
  setPendingImportFile: (file: File | null) => void;

  showHiddenCategories: boolean;
  setShowHiddenCategories: (show: boolean) => void;

  // Goal target column on the desktop planning table (synced per user)
  showBudgetTargetColumn: boolean;
  toggleBudgetTargetColumn: () => void;
  /** Applies the synced value: cache only, no write back. */
  setShowBudgetTargetColumn: (show: boolean) => void;

  // Side panel beside the desktop planning table
  planningPanelOpen: boolean;
  setPlanningPanelOpen: (open: boolean) => void;
  // Same panel on a narrow screen, where it opens over the table (not remembered)
  planningOverlayPanelOpen: boolean;
  setPlanningOverlayPanelOpen: (open: boolean) => void;

  // Privacy mode - masks visible numeric digits across the UI
  privacyMaskNumbers: boolean;
  setPrivacyMaskNumbers: (enabled: boolean) => void;
  togglePrivacyMaskNumbers: () => void;
}

export const useUiStore = create<UiState>((set) => ({
  commandPaletteOpen: false,
  setCommandPaletteOpen: (open) => set({ commandPaletteOpen: open }),
  toggleCommandPalette: () => set((state) => ({ commandPaletteOpen: !state.commandPaletteOpen })),
  classicFont: (() => {
    const font = readStoredPref<ClassicFontId>(
      CLASSIC_FONT_STORAGE_KEY,
      (stored) => (isClassicFontId(stored) ? stored : undefined),
      'poppins'
    );
    applyClassicFont(font);
    return font;
  })(),
  setClassicFont: (font) => {
    applyClassicFont(font);
    writeStoredPref(CLASSIC_FONT_STORAGE_KEY, font === 'poppins' ? null : font);
    persistUserPreferencesPatch({ classic_font: font });
    set({ classicFont: font });
  },
  textSize: (() => {
    const size = readStoredPref<TextSize>(
      TEXT_SIZE_STORAGE_KEY,
      (stored) => (isTextSize(stored) ? stored : undefined),
      'default'
    );
    applyTextSize(size);
    return size;
  })(),
  setTextSize: (size) => {
    applyTextSize(size);
    writeStoredPref(TEXT_SIZE_STORAGE_KEY, size === 'default' ? null : size);
    set({ textSize: size });
  },
  sidebarPinned: readStoredPref(SIDEBAR_PINNED_STORAGE_KEY, (stored) => stored === '1', false),
  setSidebarPinned: (pinned) => {
    writeStoredPref(SIDEBAR_PINNED_STORAGE_KEY, pinned ? '1' : null);
    set({ sidebarPinned: pinned });
  },
  desktopBudgetLayout: readStoredPref<DesktopBudgetLayout>(
    DESKTOP_LAYOUT_STORAGE_KEY,
    (stored) => {
      if (stored === 'cards' || stored === 'compact' || stored === 'table') {
        return stored;
      }
      // Legacy migration: map old compact flag to compact layout
      if (window.localStorage.getItem(LEGACY_COMPACT_LAYOUT_KEY) === '1') {
        return 'compact';
      }
      return undefined;
    },
    'table'
  ),
  setDesktopBudgetLayout: (value) => {
    writeStoredPref(DESKTOP_LAYOUT_STORAGE_KEY, value);
    // cleanup legacy flag
    writeStoredPref(LEGACY_COMPACT_LAYOUT_KEY, null);
    persistUserPreferencesPatch({ desktop_budget_layout: value });
    set({ desktopBudgetLayout: value });
  },
  compactMobileLayout: readStoredPref(COMPACT_MOBILE_LAYOUT_KEY, (stored) => stored === '1', false),
  setCompactMobileLayout: (value) => {
    writeStoredPref(COMPACT_MOBILE_LAYOUT_KEY, value ? '1' : null);
    persistUserPreferencesPatch({ compact_mobile_layout: value });
    set({ compactMobileLayout: value });
  },
  mobileBudgetLayout: readStoredPref<MobileBudgetLayout>(
    MOBILE_BUDGET_LAYOUT_KEY,
    (stored) => {
      if (stored === 'cards' || stored === 'compact' || stored === 'table' || stored === 'tight') {
        return stored;
      }
      // Legacy migration: map old compact table flag to table layout
      if (window.localStorage.getItem(LEGACY_COMPACT_MOBILE_TABLE_KEY) === '1') {
        return 'table';
      }
      return undefined;
    },
    'cards'
  ),
  setMobileBudgetLayout: (value) => {
    writeStoredPref(MOBILE_BUDGET_LAYOUT_KEY, value);
    // cleanup legacy flag
    writeStoredPref(LEGACY_COMPACT_MOBILE_TABLE_KEY, null);
    persistUserPreferencesPatch({ mobile_budget_layout: value });
    // Tight includes a minimal toolbar; keep the Compact header pref in sync.
    if (value === 'tight') {
      writeStoredPref(COMPACT_MOBILE_LAYOUT_KEY, '1');
      persistUserPreferencesPatch({ compact_mobile_layout: true });
      set({ mobileBudgetLayout: value, compactMobileLayout: true });
      return;
    }
    set({ mobileBudgetLayout: value });
  },
  // Default to the planning workspace (resolved to the /budgeting route by
  // the router) — it's the core of the app and what users coming from YNAB
  // expect to land on. Changeable in Settings → Appearance → Default Home.
  homePage: readStoredPref<HomePageOption>(
    HOME_PAGE_STORAGE_KEY,
    (stored) =>
      stored === 'dashboard' ||
      stored === 'planning' ||
      stored === 'accounts' ||
      stored === 'analytics'
        ? stored
        : undefined,
    'planning'
  ),
  setHomePage: (page) => {
    writeStoredPref(HOME_PAGE_STORAGE_KEY, page);
    persistUserPreferencesPatch({ home_page: page });
    set({ homePage: page });
  },
  currentMonth: getMonthKey(new Date()),
  setCurrentMonth: (month) => set({ currentMonth: month }),

  selectedTransactionId: null,
  setSelectedTransactionId: (id) => set({ selectedTransactionId: id }),

  rowSelection: {},
  setRowSelection: (sel) => set({ rowSelection: sel }),

  pagination: { pageIndex: 0, pageSize: 25 },
  setPagination: (p) => set({ pagination: p }),

  isBudgetImporting: false,
  setIsBudgetImporting: (open) => set({ isBudgetImporting: open }),

  globalLocalizer: Intl.NumberFormat('en-EN', {
    style: 'currency',
    currency: 'USD',
    currencyDisplay: currencyDisplayFor('USD'),
  }),
  accountLocalizer: Intl.NumberFormat('en-EN', {
    style: 'currency',
    currency: 'USD',
    currencyDisplay: currencyDisplayFor('USD'),
  }),

  setGlobalLocalizer: (currency: string, number_format: string) => {
    const localizer = buildCurrencyLocalizer(currency, number_format);
    if (localizer) {
      set({ globalLocalizer: localizer });
    }
  },

  setAccountLocalizer: (currency: string, number_format: string) => {
    const localizer = buildCurrencyLocalizer(currency, number_format);
    if (localizer) {
      set({ accountLocalizer: localizer });
    }
  },

  selectedBudget: null,
  setSelectedBudget: (budget) => {
    // Account and category selections belong to the previous budget; keeping
    // them made entry forms load that budget's accounts and categories.
    if (useUiStore.getState().selectedBudget?.ID !== budget?.ID) {
      set({ selectedAccount: null, selectedCategories: [], lastSelectedCategoryId: null });
    }
    set({ selectedBudget: budget });

    // Update localizers when the budget changes. NumberFormat is a budget-level
    // setting that drives BOTH localizers, so rebuild both — otherwise a format
    // change only refreshes globalLocalizer and account pages (which default to
    // accountLocalizer) keep the stale format until the account is re-selected.
    if (budget?.DisplayCurrency && budget?.NumberFormat) {
      const state = useUiStore.getState();
      state.setGlobalLocalizer(budget.DisplayCurrency, budget.NumberFormat);
      const accountCurrency = state.selectedAccount?.Currency ?? budget.DisplayCurrency;
      state.setAccountLocalizer(accountCurrency, budget.NumberFormat);
    }
  },

  selectedAccount: null,
  setSelectedAccount: (account) => {
    set({ selectedAccount: account });

    if (account?.Currency) {
      const state = useUiStore.getState();
      const budget = state.selectedBudget;
      if (budget?.NumberFormat) {
        state.setAccountLocalizer(account.Currency, budget.NumberFormat);
      }
    }
  },

  selectedCategories: [],
  setSelectedCategories: (categories) => set({ selectedCategories: categories }),
  lastSelectedCategoryId: null,
  setLastSelectedCategoryId: (id) => set({ lastSelectedCategoryId: id }),

  focusCategoryId: null,
  setFocusCategoryId: (id) => set({ focusCategoryId: id }),

  highlightAddCategoryGroupId: null,
  setHighlightAddCategoryGroupId: (id) => set({ highlightAddCategoryGroupId: id }),

  highlightGoalCategoryId: null,
  setHighlightGoalCategoryId: (id) => set({ highlightGoalCategoryId: id }),

  highlightAssignmentCategoryId: null,
  setHighlightAssignmentCategoryId: (id) => set({ highlightAssignmentCategoryId: id }),

  dateRange: {
    from: subDays(new Date(), 30),
    to: new Date(),
  },
  setDateRange: (range) => set({ dateRange: range }),
  rangeOption: 'last-30',
  setRangeOption: (option) => set({ rangeOption: option }),

  transactionCurrencyDisplay: 'account', // Default to account currency since that's what users actually transacted
  setTransactionCurrencyDisplay: (display) => set({ transactionCurrencyDisplay: display }),

  currencyConversion: {
    isActive: false,
    message: '',
  },
  setCurrencyConversion: (state) =>
    set((prev) => ({
      currencyConversion: { ...prev.currencyConversion, ...state },
    })),
  resetCurrencyConversion: () =>
    set({
      currencyConversion: { isActive: false, message: '', progress: undefined, error: undefined },
    }),
  pendingImportFile: null,
  setPendingImportFile: (file) => set({ pendingImportFile: file }),

  showHiddenCategories: false,
  setShowHiddenCategories: (show) => set({ showHiddenCategories: show }),

  showBudgetTargetColumn: readStoredPref(
    BUDGET_TARGET_COLUMN_KEY,
    (stored) => stored === '1',
    false
  ),
  toggleBudgetTargetColumn: () => {
    const next = !useUiStore.getState().showBudgetTargetColumn;
    writeStoredPref(BUDGET_TARGET_COLUMN_KEY, next ? '1' : '0');
    set({ showBudgetTargetColumn: next });
    saveSyncedPreference(BUDGET_TARGET_COLUMN_PREFERENCE, next);
  },
  setShowBudgetTargetColumn: (show) => {
    writeStoredPref(BUDGET_TARGET_COLUMN_KEY, show ? '1' : '0');
    set({ showBudgetTargetColumn: show });
  },

  planningPanelOpen: readStoredPref(PLANNING_PANEL_KEY, (stored) => stored !== '0', true),
  setPlanningPanelOpen: (open) => {
    writeStoredPref(PLANNING_PANEL_KEY, open ? '1' : '0');
    set({ planningPanelOpen: open });
  },
  planningOverlayPanelOpen: false,
  setPlanningOverlayPanelOpen: (open) => set({ planningOverlayPanelOpen: open }),

  // Privacy mode (session-only, non-persistent)
  privacyMaskNumbers: false,
  setPrivacyMaskNumbers: (enabled) => set({ privacyMaskNumbers: enabled }),
  togglePrivacyMaskNumbers: () =>
    set((state) => ({ privacyMaskNumbers: !state.privacyMaskNumbers })),
}));
