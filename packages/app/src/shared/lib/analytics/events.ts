/**
 * The analytics event registry: every event the app may send, with the exact
 * props each one carries and every value each prop may take.
 *
 * The schema is the single source of truth. Types are derived from it, so an
 * unknown event, an unknown prop or a value outside a prop's list does not
 * compile; `sanitizeEvent` re-checks the same lists at runtime, so a value
 * that slips through a cast still never leaves the device. Values are fixed
 * enums or buckets only: never free text, names, amounts, dates, IDs or error
 * messages. The one exception is FREE_TEXT_PROPS below: optional, capped text
 * the owner asked for by name (the cancel dialog's note).
 */

// ---------------------------------------------------------------------------
// Shared value lists
// ---------------------------------------------------------------------------

export const COUNT_BUCKETS = ['0', '1-10', '10-100', '100-1k', '1k-10k', '10k+'] as const;
export type CountBucket = (typeof COUNT_BUCKETS)[number];

export const DURATION_BUCKETS = ['<10s', '10-60s', '1-5m', '5-15m', '15m+'] as const;
export type DurationBucket = (typeof DURATION_BUCKETS)[number];

/**
 * DURATION_BUCKETS with '<10s' split into '<1s', '1-3s' and '3-10s', for
 * things that usually take seconds (workspace open, imports, startup). The
 * three add up to the old '<10s', so charts across the switch (v1.23) still
 * compare: events before it only have '<10s'.
 */
export const TIMING_BUCKETS = ['<1s', '1-3s', '3-10s', '10-60s', '1-5m', '5-15m', '15m+'] as const;
export type TimingBucket = (typeof TIMING_BUCKETS)[number];

/**
 * app_opened's time until the app is usable (startup-timing.ts): a
 * TIMING_BUCKETS value, or why there is none. 'prompted': a screen waited on
 * the person first (sign-in, onboarding, master password, workspace/budget
 * choice, error); 'already_open': not this page load's first app_opened;
 * 'left_before': hidden or closed before it was usable.
 */
export const USABLE_BUCKETS = [
  ...TIMING_BUCKETS,
  'prompted',
  'already_open',
  'left_before',
] as const;
export type UsableBucket = (typeof USABLE_BUCKETS)[number];

export const AGE_BUCKETS = ['<1h', '1-24h', '1d+'] as const;
export type AgeBucket = (typeof AGE_BUCKETS)[number];

export const ACTIONS_BUCKETS = ['1', '2-3', '4+'] as const;
export type ActionsBucket = (typeof ACTIONS_BUCKETS)[number];

const OUTCOMES = ['ok', 'error', 'cancelled'] as const;
const YES_NO = ['yes', 'no'] as const;
const OK_ERROR = ['ok', 'error'] as const;

/**
 * Our own error codes. Raw error messages never leave the device: errors are
 * mapped to one of these (see error-codes.ts), anything unrecognised becomes
 * 'unknown'. 'none' marks a successful outcome.
 */
export const ERROR_CODES = [
  'none',
  'unknown',
  'network',
  'offline',
  'timeout',
  'cancelled',
  'bad_request',
  'unauthorized',
  'forbidden',
  'not_found',
  'conflict',
  'payment_required',
  'rate_limited',
  'server_error',
  'quota_exceeded',
  // imports
  'invalid_file',
  'parse_error',
  // bank sync
  'provider_error',
  'consent_expired',
  'invalid_token',
  'invalid_key',
  'popup_blocked',
  // AI
  'not_configured',
  'model_error',
  // push queue
  'decryption_failed',
  'invalid_payload',
  'format_too_new',
  'mutation_error',
  // sync
  'version_mismatch',
  'storage_error',
  'update_required',
  'sync_rejected',
  'mutation_quarantined',
  'snapshot_unavailable',
  'snapshot_upload_failed',
  'snapshot_download_failed',
  // a catch-up replay fell back to restoring a server snapshot
  'snapshot_fallback',
  'queue_persist_failed',
  // local database (SQLite failure class, never the message)
  'db_constraint',
  'db_locked',
  'db_corrupt',
  'db_readonly',
  'db_full',
  'db_closed',
  'db_schema',
  'db_out_of_memory',
  'db_error',
  // runtime services not bound to the active database (startup, workspace switch)
  'services_not_ready',
  // rendering and loading
  'render_error',
  'chunk_load_failed',
] as const;

/** How a space activation obtained its local database (runtime SpaceActivationPath). */
export const ACTIVATION_PATHS = [
  'server_snapshot',
  'local',
  'local_after_download_failure',
  'local_reset',
  'fresh',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

/** Step ids of pages/onboarding/onboarding-data.ts (a test keeps them equal). */
export const ONBOARDING_STEP_IDS = [
  'welcome',
  'start_mode',
  'currency',
  'ynab_import',
  'accounts',
  'categories',
  'where_heard',
  'invite_code',
  'password',
  'done',
] as const;
export type OnboardingStepId = (typeof ONBOARDING_STEP_IDS)[number];
// 'join': arrived through an invite link; 'join_code': picked "Join with an invite code".
const ONBOARDING_PATHS = ['fresh', 'ynab', 'join', 'join_code', 'demo', 'from_demo'] as const;
/** Why a typed invite code was turned down (pages/onboarding/invite-code.ts). */
export const INVITE_CODE_PROBLEMS = [
  'not_found',
  'expired',
  'incomplete',
  'no_seats',
  'restricted',
  'network',
  'unknown',
] as const;
export type InviteCodeProblem = (typeof INVITE_CODE_PROBLEMS)[number];

/** Days since signup, for first-month events (first-month.ts sends nothing after day 30). */
export const SIGNUP_DAY_BUCKETS = ['0', '1', '2', '3', '4-7', '8-14', '15-30'] as const;
export type SignupDayBucket = (typeof SIGNUP_DAY_BUCKETS)[number];
/** The first time a user reaches each early step (once per user per device). */
export const ACTIVATION_MILESTONES = [
  'first_transaction',
  'first_assign',
  'rta_zero',
  'first_import',
] as const;
export type ActivationMilestone = (typeof ACTIVATION_MILESTONES)[number];
/** Screens whose empty state we count. */
export const EMPTY_STATE_SCREENS = ['budget', 'transactions', 'reports'] as const;
export type EmptyStateScreen = (typeof EMPTY_STATE_SCREENS)[number];

/** Page guides (features/page-guides): one per page that has one. */
export const PAGE_GUIDE_IDS = [
  'budget',
  'accounts',
  'transactions',
  'reports',
  'home',
  'rules',
  'recurring',
  'imports',
  'workspaces',
  'security',
  'currencies',
] as const;
export type PageGuideId = (typeof PAGE_GUIDE_IDS)[number];

export const IMPORT_SOURCES = ['ynab_api', 'ynab_zip', 'csv', 'pdf', 'ofx', 'qif', 'camt'] as const;
export type ImportSource = (typeof IMPORT_SOURCES)[number];
const IMPORT_CONTEXTS = ['onboarding', 'app'] as const;

/** Onboarding YNAB step: how the user tried to bring their data. */
export const YNAB_IMPORT_METHODS = ['api', 'zip'] as const;
export type YnabImportMethod = (typeof YNAB_IMPORT_METHODS)[number];
/** A method, or leaving the YNAB step for the fresh path without importing. */
const YNAB_IMPORT_CHOICES = [...YNAB_IMPORT_METHODS, 'start_fresh'] as const;
/** Why a YNAB token or export was rejected (pages/onboarding/steps/ynab-source-errors.ts). */
export const YNAB_SOURCE_FAILURE_REASONS = [
  'unauthorized',
  'rate_limited',
  'network',
  'no_plans',
  'not_zip',
  'not_ynab_export',
  'unknown',
] as const;
/** Which help the user opened on the YNAB step. */
export const YNAB_HELP_TOPICS = [
  'token_steps',
  'token_popover',
  'ynab_developer_settings',
  'import_guide',
] as const;
export type YnabHelpTopic = (typeof YNAB_HELP_TOPICS)[number];

/**
 * YNAB import review screen (verification ended with warnings): which checks
 * differ, the cause kinds the verifier reports (YNABReadyToAssignCategoryCause
 * reason, plus months it could not attribute), and the user's decision.
 */
const YNAB_REVIEW_CHECKS = ['rta', 'category', 'both'] as const;
export type YnabReviewChecks = (typeof YNAB_REVIEW_CHECKS)[number];
/** Whether every differing month is more than 12 months old. */
const YNAB_REVIEW_RECENCY = ['older_only', 'includes_recent'] as const;
export type YnabReviewRecency = (typeof YNAB_REVIEW_RECENCY)[number];
/** 'left': the screen closed (form unmounted) without a choice. */
const YNAB_REVIEW_DECISIONS = ['keep', 'remove', 'left'] as const;
export type YnabReviewDecision = (typeof YNAB_REVIEW_DECISIONS)[number];

const BANK_PROVIDERS = ['simplefin', 'enablebanking'] as const;
const BANK_SYNC_TRIGGERS = ['manual', 'auto', 'link'] as const;

/** AccountTypeEnum values (core), plus 'other' for anything unexpected. */
const ACCOUNT_TYPES = [
  'Checking',
  'Savings',
  'Cash',
  'Credit',
  'Loan',
  'Mortgage',
  'Real Estate',
  'Other Asset',
  'Investment',
  'Crypto',
  'Retirement',
  'other',
] as const;

/** GoalType values (core). */
export const GOAL_TYPES = [
  'monthly',
  'yearly',
  'target-date',
  'monthly-savings',
  'target-balance',
] as const;
/** Goal funding actions in the budget view. */
const GOAL_FUNDING_METHODS = ['auto_assign_underfunded', 'fund_underfunded', 'fund_goal'] as const;

/** RuleMode (core): one_time rules run by hand. */
const RULE_TRIGGERS = ['manual', 'continuous', 'autofill'] as const;
/** What started a rule run. */
const RULE_RUN_TRIGGERS = ['manual', 'on_add', 'bank_sync', 'import'] as const;

/** RecurringIntervalUnit (core). */
const RECURRING_FREQUENCIES = ['day', 'week', 'month', 'year'] as const;
const RECURRING_KINDS = ['expense', 'income', 'transfer'] as const;
const RECURRING_POST_HOW = ['mark_ready', 'post_now'] as const;

/** Where a new transaction came from. */
export const TRANSACTION_ENTRIES = [
  'inline',
  'dialog',
  'mobile_dialog',
  'command_palette',
  'receipt_scan',
  'ai_assistant',
  'cc_payment',
  'archive_balance',
  'transfer_convert',
  'recurring',
  'bank_sync',
  'import',
  'push',
  'other',
] as const;
export type TransactionEntry = (typeof TRANSACTION_ENTRIES)[number];

/** Settings → Data: the CSV zip and the SQLite database backup. */
const EXPORT_FORMATS = ['csv', 'sqlite'] as const;

const FEATURES = [
  'reports',
  'rules',
  'recurring',
  'goals',
  'scenarios',
  'shared_budget',
  'multi_currency',
  'reconcile',
  'split',
  'transfer_convert',
] as const;
const FEATURE_ACTIONS = ['opened', 'created'] as const;

/** Small counts (accounts in an import file). */
export const SMALL_COUNT_BUCKETS = ['0', '1', '2', '3-5', '6-10', '11+'] as const;
export type SmallCountBucket = (typeof SMALL_COUNT_BUCKETS)[number];

/** Notebook question data sources (features/reports QUESTION_SOURCES; a test keeps them equal). */
export const REPORT_DATA_SOURCES = [
  'transactions',
  'budget',
  'accounts',
  'balances',
  'scheduled',
  'upcoming',
  'payees',
] as const;
export type ReportDataSource = (typeof REPORT_DATA_SOURCES)[number];
/** Resolved chart types (features/reports VISUALIZATIONS without 'auto'; a test keeps them equal). */
export const REPORT_CHART_TYPES = [
  'number',
  'line',
  'bar',
  'area',
  'pie',
  'table',
  'trend',
  'combo',
  'pivot',
  'calendar',
  'waterfall',
  'sankey',
  'scatter',
  'row',
  'treemap',
  'radar',
  'progress',
] as const;
export type ReportChartType = (typeof REPORT_CHART_TYPES)[number];
/** Resolved bar/area stacking ('none' for every other chart). */
const REPORT_STACKINGS = ['none', 'stacked', 'percent'] as const;
/** Where a new notebook question started. */
export const QUESTION_STARTS = ['blank', 'example', 'prebuilt'] as const;
export type QuestionStart = (typeof QUESTION_STARTS)[number];
/** Prebuilt report keys (pages/analytics REPORT_ORDER; a test keeps them equal), 'none' otherwise. */
export const PREBUILT_REPORT_IDS = [
  'wealth',
  'spending',
  'in-out',
  'plan',
  'money-map',
  'scenario',
  'ledger',
] as const;
export type PrebuiltReportId = (typeof PREBUILT_REPORT_IDS)[number];
const REPORT_KINDS = ['prebuilt', 'question', 'sql_question', 'dashboard'] as const;
/** What a click on a chart value opened (drill.ts DrillAction; filter split into keep/drop). */
export const DRILL_ACTIONS = [
  'records',
  'transactions',
  'breakout',
  'zoom',
  'keep',
  'drop',
] as const;
export type DrillActionKind = (typeof DRILL_ACTIONS)[number];
/** 'clear' is "Clear filters". */
const DASHBOARD_FILTERS = ['date', 'accounts', 'category_groups', 'clear'] as const;
export type DashboardFilterKind = (typeof DASHBOARD_FILTERS)[number];
const REPORT_EXPORT_FORMATS = ['csv', 'png', 'csv_zip'] as const;
/** question: the question page; card: a dashboard or home card; pivot: a pivot table's own CSV button. */
const REPORT_EXPORT_SCOPES = ['question', 'card', 'dashboard', 'pivot'] as const;
export type ReportExportScope = (typeof REPORT_EXPORT_SCOPES)[number];

/** One committed edit of the home page (never a drag frame). */
export const HOME_LAYOUT_ACTIONS = [
  'moved',
  'removed',
  'resized',
  'added_card',
  'added_question',
  'replaced_question',
  'reset',
  'dashboard_as_home',
  'stopped_dashboard_as_home',
] as const;
export type HomeLayoutAction = (typeof HOME_LAYOUT_ACTIONS)[number];
const HOME_LAYOUTS = ['desktop', 'phone'] as const;

/** First-steps checklist steps (shared/lib/first-steps FirstStepId, snake_case). */
export const FIRST_STEP_EVENT_IDS = [
  'goal',
  'assign',
  'transaction',
  'return',
  'share',
  'every_coin',
] as const;
export type FirstStepEventId = (typeof FIRST_STEP_EVENT_IDS)[number];
const FIRST_STEPS_TOGGLES = ['hidden', 'shown', 'collapsed', 'expanded'] as const;

const MONEY_INTEGRITY_KINDS = ['transactions', 'account_balance'] as const;

/** CANCEL_REASON_OPTIONS values. The dialog's note is a FREE_TEXT_PROPS entry. */
const CANCEL_REASONS = [
  'too_expensive',
  'missing_features',
  'bugs_or_performance',
  'switching_apps',
  'other',
] as const;

/** Each setting and the values it may report. */
export const SETTING_VALUES = {
  rta_mode: ['cumulative', 'monthly'],
  budget_row_density: ['compact', 'comfortable'],
  transaction_row_density: ['compact', 'comfortable'],
  inline_entry: ['inline', 'dialog'],
  theme: ['default', 'phosphor', 'mesa', 'obsidian', 'paper'],
  language: ['en', 'de', 'fr', 'es', 'nl'],
  week_start: ['sunday', 'monday'],
  same_day_order: ['newest', 'amount'],
  show_transaction_time: ['on', 'off'],
  hide_zero_amounts: ['on', 'off'],
  number_animations: ['on', 'off'],
  dialog_blur: ['on', 'off'],
  sidebar_pinned: ['on', 'off'],
  text_size: ['default', 'large', 'larger'],
  home_page: ['dashboard', 'planning', 'accounts', 'analytics'],
} as const satisfies Record<string, readonly string[]>;
export type SettingKey = keyof typeof SETTING_VALUES;
export type SettingValue<S extends SettingKey> = (typeof SETTING_VALUES)[S][number];

const SETTING_KEYS = Object.keys(SETTING_VALUES) as SettingKey[];
const ALL_SETTING_VALUES = [...new Set(Object.values(SETTING_VALUES).flat())];

// ---------------------------------------------------------------------------
// The registry
// ---------------------------------------------------------------------------

const NONE = {} as const;

export const EVENT_SCHEMA = {
  // Name-only events kept under their historical names.
  'Transaction Logged': { entry: TRANSACTION_ENTRIES },
  'Transaction Edited': NONE,
  'Transaction Deleted': NONE,
  'Account Added': { type: ACCOUNT_TYPES, currency_is_budget_currency: YES_NO },
  'Assignment Upserted': NONE,
  'Category Added': NONE,
  'Category Edited': NONE,
  'Category Deleted': NONE,
  'Category Group Added': NONE,
  'Category Group Edited': NONE,
  'Category Group Deleted': NONE,
  'Budget Created': NONE,
  'Imported from YNAB': NONE,
  'Imported CSV/PDF': NONE,
  'Shared Budget': NONE,
  'Signup Viewed': NONE,
  'Trial Started': NONE,

  // Onboarding
  onboarding_step_viewed: { step: ONBOARDING_STEP_IDS, path: ONBOARDING_PATHS },
  onboarding_step_completed: {
    step: ONBOARDING_STEP_IDS,
    path: ONBOARDING_PATHS,
    duration_bucket: DURATION_BUCKETS,
  },
  onboarding_step_back: {
    from: ONBOARDING_STEP_IDS,
    to: ONBOARDING_STEP_IDS,
    path: ONBOARDING_PATHS,
  },
  // The tab was closed or hidden for good while onboarding was open.
  onboarding_left: {
    step: ONBOARDING_STEP_IDS,
    path: ONBOARDING_PATHS,
    duration_bucket: DURATION_BUCKETS,
  },
  // A reload reopened setup where it was left (since v1.23.2).
  onboarding_resumed: { step: ONBOARDING_STEP_IDS, path: ONBOARDING_PATHS },
  onboarding_finished: { path: ONBOARDING_PATHS, duration_bucket: DURATION_BUCKETS },
  // The invite-code step turned a code down (the code itself is never sent).
  onboarding_invite_code_rejected: { reason: INVITE_CODE_PROBLEMS },
  // The demo budget's banner: "Start my own budget".
  demo_start_own_clicked: NONE,

  // First month (first-month.ts)
  // usable_bucket: time from navigation start until the first screen's data
  // is shown (see USABLE_BUCKETS), since v1.23.
  app_opened: { day: SIGNUP_DAY_BUCKETS, usable_bucket: USABLE_BUCKETS },
  activation_milestone: { milestone: ACTIVATION_MILESTONES, day: SIGNUP_DAY_BUCKETS },
  session_summary: {
    day: SIGNUP_DAY_BUCKETS,
    duration_bucket: DURATION_BUCKETS,
    transactions_bucket: COUNT_BUCKETS,
    assignments_bucket: COUNT_BUCKETS,
    imported: YES_NO,
  },
  empty_state_viewed: { screen: EMPTY_STATE_SCREENS },

  // Page guides ("How this works"), opened automatically or by hand.
  page_guide_shown: { guide: PAGE_GUIDE_IDS },
  page_guide_completed: { guide: PAGE_GUIDE_IDS },
  page_guide_skipped: { guide: PAGE_GUIDE_IDS },

  // Onboarding YNAB step (before import_started, which fires only after the password step)
  ynab_import_method_chosen: { method: YNAB_IMPORT_CHOICES },
  ynab_import_source_loaded: { method: YNAB_IMPORT_METHODS },
  ynab_import_validation_failed: {
    method: YNAB_IMPORT_METHODS,
    reason: YNAB_SOURCE_FAILURE_REASONS,
  },
  ynab_import_help_opened: { topic: YNAB_HELP_TOPICS },

  // Imports
  import_started: { source: IMPORT_SOURCES, context: IMPORT_CONTEXTS },
  import_finished: {
    source: IMPORT_SOURCES,
    context: IMPORT_CONTEXTS,
    outcome: OUTCOMES,
    error_code: ERROR_CODES,
    rows_bucket: COUNT_BUCKETS,
    duration_bucket: TIMING_BUCKETS,
  },

  // A YNAB import whose verification found differences: the review screen's
  // shape (counts bucketed, cause kinds as yes/no, never months or amounts)
  // and what the user decided.
  ynab_import_review_shown: {
    source: IMPORT_SOURCES,
    context: IMPORT_CONTEXTS,
    checks: YNAB_REVIEW_CHECKS,
    rta_months_bucket: SMALL_COUNT_BUCKETS,
    months_checked_bucket: COUNT_BUCKETS,
    category_values_bucket: COUNT_BUCKETS,
    cause_cash_overspend: YES_NO,
    cause_assigned_diff: YES_NO,
    cause_not_attributed: YES_NO,
    category_assigned: YES_NO,
    category_activity: YES_NO,
    category_available: YES_NO,
    debt_adjustments: YES_NO,
    recency: YNAB_REVIEW_RECENCY,
  },
  ynab_import_review_decided: {
    source: IMPORT_SOURCES,
    context: IMPORT_CONTEXTS,
    decision: YNAB_REVIEW_DECISIONS,
    duration_bucket: DURATION_BUCKETS,
  },

  // A finished import whose file names its accounts ("Accounts in this file"):
  // how many accounts, where they went, and whether an earlier choice was reused.
  import_accounts_mapped: {
    source: IMPORT_SOURCES,
    accounts_bucket: SMALL_COUNT_BUCKETS,
    existing_bucket: SMALL_COUNT_BUCKETS,
    new_bucket: SMALL_COUNT_BUCKETS,
    skipped_bucket: SMALL_COUNT_BUCKETS,
    remembered: YES_NO,
  },

  // Bank sync
  bank_connect_started: { provider: BANK_PROVIDERS },
  bank_connect_finished: { provider: BANK_PROVIDERS, outcome: OUTCOMES, error_code: ERROR_CODES },
  bank_sync_run: {
    provider: BANK_PROVIDERS,
    trigger: BANK_SYNC_TRIGGERS,
    outcome: OK_ERROR,
    error_code: ERROR_CODES,
    new_tx_bucket: COUNT_BUCKETS,
  },

  // AI assistant (never the prompt or the reply)
  ai_assistant_opened: NONE,
  ai_message_sent: { outcome: OK_ERROR, error_code: ERROR_CODES },

  // Goals
  goal_created: { type: GOAL_TYPES },
  goal_edited: { type: GOAL_TYPES },
  goal_deleted: { type: GOAL_TYPES },
  goal_funded: { method: GOAL_FUNDING_METHODS },

  // Rules
  rule_created: { trigger: RULE_TRIGGERS, actions_bucket: ACTIONS_BUCKETS },
  rule_edited: { trigger: RULE_TRIGGERS, actions_bucket: ACTIONS_BUCKETS },
  rule_deleted: { trigger: RULE_TRIGGERS, actions_bucket: ACTIONS_BUCKETS },
  rule_run: { trigger: RULE_RUN_TRIGGERS, outcome: OK_ERROR, matched_bucket: COUNT_BUCKETS },
  rule_run_undone: NONE,

  // Recurring
  recurring_created: { frequency: RECURRING_FREQUENCIES, kind: RECURRING_KINDS },
  recurring_edited: { frequency: RECURRING_FREQUENCIES, kind: RECURRING_KINDS },
  recurring_deleted: { frequency: RECURRING_FREQUENCIES, kind: RECURRING_KINDS },
  recurring_posted: { how: RECURRING_POST_HOW },
  recurring_skipped: NONE,

  // Push API (a device applying a queued push item)
  push_applied: { outcome: OK_ERROR, error_code: ERROR_CODES, age_bucket: AGE_BUCKETS },

  // Workspaces, accounts, settings
  workspace_switched: NONE,
  account_closed: NONE,
  reconcile_completed: NONE,
  setting_changed: { setting: SETTING_KEYS, value: ALL_SETTING_VALUES },

  // Start-up check for transactions an older build saved without a date:
  // how many it found (0 = clean, sent once per space and browser) and each
  // one the user gave a date to.
  undated_transactions_checked: { found_bucket: SMALL_COUNT_BUCKETS, suggested: YES_NO },
  undated_transaction_dated: { kept_suggestion: YES_NO },

  // Export
  export_done: { format: EXPORT_FORMATS },
  backup_downloaded: { format: EXPORT_FORMATS },

  // Reports: the question builder, saved questions, dashboards
  question_started: { from: QUESTION_STARTS },
  question_saved: {
    source: REPORT_DATA_SOURCES,
    chart: REPORT_CHART_TYPES,
    stacking: REPORT_STACKINGS,
    mode: ['new', 'edited'],
  },
  report_opened: { kind: REPORT_KINDS, report: [...PREBUILT_REPORT_IDS, 'none'] },
  report_drilled: { chart: REPORT_CHART_TYPES, action: DRILL_ACTIONS },
  dashboard_filter_applied: { filter: DASHBOARD_FILTERS },
  report_exported: { format: REPORT_EXPORT_FORMATS, scope: REPORT_EXPORT_SCOPES },

  // Home page layout
  home_layout_changed: { action: HOME_LAYOUT_ACTIONS, layout: HOME_LAYOUTS },

  // First-steps checklist (ticked on this device by this user)
  first_step_completed: { step: FIRST_STEP_EVENT_IDS },
  first_steps_finished: NONE,
  first_steps_toggled: { action: FIRST_STEPS_TOGGLES },

  // Usage
  feature_used: { feature: FEATURES, action: FEATURE_ACTIONS },

  // Health
  sync_error: { code: ERROR_CODES },
  snapshot_restore: { outcome: OK_ERROR, error_code: ERROR_CODES, mode: ['replay', 'reset'] },
  // Every workspace open: the denominator for sync failures. A fallback path
  // (local_after_download_failure, local_reset) with outcome ok is still a
  // failure worth counting; error_code is the code of what caused it.
  space_activation: {
    outcome: OK_ERROR,
    path: ACTIVATION_PATHS,
    error_code: ERROR_CODES,
    duration_bucket: TIMING_BUCKETS,
  },
  update_required_shown: NONE,
  money_integrity_warning_shown: { kind: MONEY_INTEGRITY_KINDS },

  // Commerce ('Purchase' has its own typed helper in analytics.ts)
  // has_note: whether the cancel dialog's note was filled in; the note
  // itself is a FREE_TEXT_PROPS entry.
  'Subscription Canceled': { reason: CANCEL_REASONS, has_note: YES_NO },
} as const satisfies Record<string, Record<string, readonly string[]>>;

export type AnalyticsEventName = keyof typeof EVENT_SCHEMA;
const EVENT_NAMES: ReadonlySet<string> = new Set(Object.keys(EVENT_SCHEMA));

/**
 * Free-text props, each with its maximum length in characters. Optional:
 * trimmed, capped, and left out when empty. Only add one when the owner has
 * asked for that text in analytics; everything else stays enum-only.
 */
export const FREE_TEXT_PROPS = {
  // The cancel dialog's note (the owner wants cancel notes in PostHog).
  'Subscription Canceled': { note: 1000 },
} as const satisfies Partial<Record<AnalyticsEventName, Record<string, number>>>;

type FreeTextProps<E extends AnalyticsEventName> = E extends keyof typeof FREE_TEXT_PROPS
  ? { -readonly [K in keyof (typeof FREE_TEXT_PROPS)[E]]?: string }
  : unknown;

/**
 * The exact props of an event: every enum key required, each a value from its
 * list, plus the event's optional free-text props.
 */
export type AnalyticsEventProps<E extends AnalyticsEventName> = {
  -readonly [
    K in keyof (typeof EVENT_SCHEMA)[E]
  ]: (typeof EVENT_SCHEMA)[E][K] extends readonly (infer V)[] ? V : never;
} & FreeTextProps<E>;

/** Trim and cap free text to max characters (code points). */
export function capFreeText(value: string, max: number): string {
  const trimmed = value.trim();
  const chars = Array.from(trimmed);
  return chars.length <= max ? trimmed : chars.slice(0, max).join('').trimEnd();
}

/** Events that carry no props. */
export type NameOnlyEventName = {
  [E in AnalyticsEventName]: keyof (typeof EVENT_SCHEMA)[E] extends never ? E : never;
}[AnalyticsEventName];

export type AnalyticsEventArgs<E extends AnalyticsEventName> = E extends NameOnlyEventName
  ? []
  : [props: AnalyticsEventProps<E>];

/**
 * Rebuild an event's props from its schema: only known keys, only listed
 * values. Returns null when the event is unknown or any prop is missing or out
 * of its list (an out-of-list error_code becomes 'unknown' instead). The input
 * object is never forwarded, so stray keys cannot ride along.
 */
export function sanitizeEvent(name: string, props: unknown): Record<string, string> | null {
  if (!EVENT_NAMES.has(name)) return null;
  const schema = EVENT_SCHEMA[name as AnalyticsEventName] as Record<string, readonly string[]>;
  const input = (props && typeof props === 'object' ? props : {}) as Record<string, unknown>;
  const out: Record<string, string> = {};
  for (const [key, allowed] of Object.entries(schema)) {
    const value = input[key];
    if (typeof value === 'string' && allowed.includes(value)) {
      out[key] = value;
    } else if (key === 'error_code' || key === 'code') {
      out[key] = 'unknown';
    } else {
      return null;
    }
  }
  if (name === 'setting_changed') {
    const allowed = SETTING_VALUES[out.setting as SettingKey] as readonly string[] | undefined;
    if (!allowed?.includes(out.value)) return null;
  }
  const freeText = (FREE_TEXT_PROPS as Partial<Record<string, Record<string, number>>>)[name];
  for (const [key, max] of Object.entries(freeText ?? {})) {
    const value = input[key];
    if (typeof value !== 'string') continue;
    const text = capFreeText(value, max);
    if (text) out[key] = text;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Bucket helpers
// ---------------------------------------------------------------------------

export function countBucket(n: number): CountBucket {
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n <= 10) return '1-10';
  if (n <= 100) return '10-100';
  if (n <= 1000) return '100-1k';
  if (n <= 10000) return '1k-10k';
  return '10k+';
}

export function durationBucket(ms: number): DurationBucket {
  const s = Number.isFinite(ms) ? ms / 1000 : 0;
  if (s < 10) return '<10s';
  if (s < 60) return '10-60s';
  if (s < 300) return '1-5m';
  if (s < 900) return '5-15m';
  return '15m+';
}

export function timingBucket(ms: number): TimingBucket {
  const s = Number.isFinite(ms) ? ms / 1000 : 0;
  if (s < 1) return '<1s';
  if (s < 3) return '1-3s';
  if (s < 10) return '3-10s';
  return durationBucket(ms) as Exclude<DurationBucket, '<10s'>;
}

export function ageBucket(ms: number): AgeBucket {
  const h = Number.isFinite(ms) ? ms / 3_600_000 : 0;
  if (h < 1) return '<1h';
  if (h < 24) return '1-24h';
  return '1d+';
}

export function smallCountBucket(n: number): SmallCountBucket {
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n === 1) return '1';
  if (n === 2) return '2';
  if (n <= 5) return '3-5';
  if (n <= 10) return '6-10';
  return '11+';
}

export function actionsBucket(n: number): ActionsBucket {
  if (n <= 1) return '1';
  if (n <= 3) return '2-3';
  return '4+';
}
