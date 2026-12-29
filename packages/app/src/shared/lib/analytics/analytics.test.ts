import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CaptureResult } from 'posthog-js';
import { QUESTION_SOURCES, VISUALIZATIONS } from '@features/reports/lib/question';
import { REPORT_ORDER } from '@pages/analytics/report-questions';
import { ONBOARDING_STEPS } from '@pages/onboarding/onboarding-data';
import { SUPPORTED_LOCALES } from '@shared/runtime/locale-preference';
import {
  countBucket,
  durationBucket,
  EVENT_SCHEMA,
  FREE_TEXT_PROPS,
  ONBOARDING_STEP_IDS,
  PREBUILT_REPORT_IDS,
  REPORT_CHART_TYPES,
  REPORT_DATA_SOURCES,
  sanitizeEvent,
  SETTING_VALUES,
  smallCountBucket,
  timingBucket,
} from './events';

const posthog = {
  init: vi.fn(),
  capture: vi.fn(),
  identify: vi.fn(),
  reset: vi.fn(),
};
vi.mock('posthog-js', () => ({ default: posthog }));

const envState = { selfHost: false };
vi.mock('@shared/lib/env', () => ({
  get IS_SELF_HOSTABLE_BUILD() {
    return envState.selfHost;
  },
}));

type TrackModule = typeof import('./track');

async function loadTrack(): Promise<TrackModule> {
  vi.resetModules();
  vi.stubEnv('VITE_POSTHOG_KEY', 'phc_test');
  return import('./track');
}

/** Let the dynamic posthog import and the flush settle. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  envState.selfHost = false;
  for (const fn of Object.values(posthog)) fn.mockReset();
  localStorage.clear();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

describe('event registry', () => {
  it('rejects unknown events', () => {
    expect(sanitizeEvent('Payee Renamed', {})).toBeNull();
    expect(sanitizeEvent('__proto__', {})).toBeNull();
  });

  it('forwards only schema keys, never extra props', () => {
    const out = sanitizeEvent('goal_created', {
      type: 'monthly',
      name: 'Holiday in Rome',
      amount: 1200,
    });
    expect(out).toEqual({ type: 'monthly' });
  });

  it('drops an event whose value is outside its list', () => {
    expect(sanitizeEvent('goal_created', { type: 'Holiday in Rome' })).toBeNull();
    expect(sanitizeEvent('import_started', { source: 'csv' })).toBeNull(); // missing context
  });

  it('turns an unlisted error_code into unknown instead of forwarding text', () => {
    const out = sanitizeEvent('ai_message_sent', {
      outcome: 'error',
      error_code: 'Request failed: invalid API key sk-123',
    });
    expect(out).toEqual({ outcome: 'error', error_code: 'unknown' });
  });

  it('checks setting_changed values against that setting', () => {
    expect(sanitizeEvent('setting_changed', { setting: 'theme', value: 'paper' })).toEqual({
      setting: 'theme',
      value: 'paper',
    });
    expect(sanitizeEvent('setting_changed', { setting: 'theme', value: 'monday' })).toBeNull();
  });

  it('keeps cancel reasons to the fixed options', () => {
    expect(sanitizeEvent('Subscription Canceled', { reason: 'other', has_note: 'no' })).toEqual({
      reason: 'other',
      has_note: 'no',
    });
    expect(
      sanitizeEvent('Subscription Canceled', { reason: 'my bank is slow', has_note: 'no' })
    ).toBeNull();
    expect(sanitizeEvent('Subscription Canceled', { reason: 'other' })).toBeNull();
  });

  it('forwards the cancel note trimmed, capped at 1000 characters, and only when set', () => {
    expect(
      sanitizeEvent('Subscription Canceled', {
        reason: 'other',
        has_note: 'yes',
        note: '  too slow  ',
      })
    ).toEqual({ reason: 'other', has_note: 'yes', note: 'too slow' });
    const long = sanitizeEvent('Subscription Canceled', {
      reason: 'other',
      has_note: 'yes',
      note: 'é'.repeat(1500),
    });
    expect(Array.from(long?.note ?? '')).toHaveLength(1000);
    expect(
      sanitizeEvent('Subscription Canceled', { reason: 'other', has_note: 'no', note: '   ' })
    ).toEqual({ reason: 'other', has_note: 'no' });
    expect(
      sanitizeEvent('Subscription Canceled', { reason: 'other', has_note: 'no', note: 42 })
    ).toEqual({ reason: 'other', has_note: 'no' });
  });

  it('allows free text only on the events listed in FREE_TEXT_PROPS', () => {
    expect(sanitizeEvent('goal_created', { type: 'monthly', note: 'Holiday in Rome' })).toEqual({
      type: 'monthly',
    });
    expect(Object.keys(FREE_TEXT_PROPS)).toEqual(['Subscription Canceled']);
  });

  it('only allows enum strings as values', () => {
    for (const [name, props] of Object.entries(EVENT_SCHEMA)) {
      for (const values of Object.values(props as Record<string, readonly string[]>)) {
        expect(
          values.every((v) => typeof v === 'string' && v.length < 40),
          name
        ).toBe(true);
      }
    }
  });

  it('matches the real onboarding steps and locales', () => {
    expect([...ONBOARDING_STEP_IDS].sort()).toEqual(ONBOARDING_STEPS.map((s) => s.id).sort());
    expect([...SETTING_VALUES.language].sort()).toEqual([...SUPPORTED_LOCALES].sort());
  });

  it('matches the real report sources, chart types and prebuilt reports', () => {
    expect([...REPORT_DATA_SOURCES].sort()).toEqual([...QUESTION_SOURCES].sort());
    expect([...REPORT_CHART_TYPES].sort()).toEqual(
      VISUALIZATIONS.filter((v) => v !== 'auto').sort()
    );
    expect([...PREBUILT_REPORT_IDS].sort()).toEqual([...REPORT_ORDER].sort());
  });

  it('keeps the v1.21 feature events to their fixed values', () => {
    expect(
      sanitizeEvent('question_saved', {
        source: 'budget',
        chart: 'sankey',
        stacking: 'none',
        mode: 'new',
        name: 'Groceries',
      })
    ).toEqual({ source: 'budget', chart: 'sankey', stacking: 'none', mode: 'new' });
    expect(
      sanitizeEvent('question_saved', {
        source: 'budget',
        chart: 'auto',
        stacking: 'none',
        mode: 'new',
      })
    ).toBeNull();
    expect(sanitizeEvent('report_opened', { kind: 'prebuilt', report: 'money-map' })).toEqual({
      kind: 'prebuilt',
      report: 'money-map',
    });
    expect(sanitizeEvent('report_opened', { kind: 'question', report: 'q-123' })).toBeNull();
    expect(sanitizeEvent('report_drilled', { chart: 'bar', action: 'keep' })).not.toBeNull();
    expect(sanitizeEvent('dashboard_filter_applied', { filter: 'payees' })).toBeNull();
    expect(
      sanitizeEvent('report_exported', { format: 'csv_zip', scope: 'dashboard' })
    ).not.toBeNull();
    expect(sanitizeEvent('report_exported', { format: 'xlsx', scope: 'card' })).toBeNull();
    expect(
      sanitizeEvent('home_layout_changed', { action: 'moved', layout: 'phone' })
    ).not.toBeNull();
    expect(sanitizeEvent('home_layout_changed', { action: 'moved', layout: 'tablet' })).toBeNull();
    expect(sanitizeEvent('first_step_completed', { step: 'every_coin' })).not.toBeNull();
    expect(sanitizeEvent('first_step_completed', { step: 'everyCoin' })).toBeNull();
    expect(sanitizeEvent('first_steps_finished', {})).toEqual({});
    expect(
      sanitizeEvent('import_accounts_mapped', {
        source: 'ofx',
        accounts_bucket: '3-5',
        existing_bucket: '2',
        new_bucket: '1',
        skipped_bucket: '0',
        remembered: 'yes',
      })
    ).not.toBeNull();
    expect(
      sanitizeEvent('import_accounts_mapped', {
        source: 'ofx',
        accounts_bucket: '4',
        existing_bucket: '2',
        new_bucket: '1',
        skipped_bucket: '0',
        remembered: 'yes',
      })
    ).toBeNull();
  });

  it('buckets small counts', () => {
    expect([0, 1, 2, 3, 5, 6, 10, 11, 400].map(smallCountBucket)).toEqual([
      '0',
      '1',
      '2',
      '3-5',
      '3-5',
      '6-10',
      '6-10',
      '11+',
      '11+',
    ]);
  });

  it('buckets counts and durations', () => {
    expect([0, 1, 10, 11, 1000, 10001].map(countBucket)).toEqual([
      '0',
      '1-10',
      '1-10',
      '10-100',
      '100-1k',
      '10k+',
    ]);
    expect([5_000, 30_000, 120_000, 600_000, 3_600_000].map(durationBucket)).toEqual([
      '<10s',
      '10-60s',
      '1-5m',
      '5-15m',
      '15m+',
    ]);
    expect([0, 999, 1_000, 2_999, 3_000, 9_999, 10_000, 60_000, NaN].map(timingBucket)).toEqual([
      '<1s',
      '<1s',
      '1-3s',
      '1-3s',
      '3-10s',
      '3-10s',
      '10-60s',
      '1-5m',
      '<1s',
    ]);
  });

  it('rejects unknown events and props at compile time', async () => {
    const { track } = await loadTrack();
    const typeChecks = () => {
      // @ts-expect-error unknown event
      track('Payee Renamed');
      // @ts-expect-error unknown prop
      track('goal_created', { type: 'monthly', name: 'Rome' });
      // @ts-expect-error value outside the list
      track('goal_created', { type: 'Rome' });
      // @ts-expect-error props on a name-only event
      track('workspace_switched', { id: '1' });
    };
    expect(typeChecks).toBeTypeOf('function');
  });
});

// ---------------------------------------------------------------------------
// Opt-out paths
// ---------------------------------------------------------------------------

describe('sending', () => {
  it('self-host sends and initializes nothing', async () => {
    envState.selfHost = true;
    const a = await loadTrack();
    a.setAnalyticsSubject({ kind: 'user', id: 'user_1', optedOut: false });
    a.track('workspace_switched');
    a.trackPageView('/budgeting');
    await settle();
    expect(posthog.init).not.toHaveBeenCalled();
    expect(posthog.capture).not.toHaveBeenCalled();
  });

  it('sends nothing without a PostHog key', async () => {
    vi.resetModules();
    vi.stubEnv('VITE_POSTHOG_KEY', '');
    const a = await import('./track');
    a.setAnalyticsSubject({ kind: 'anonymous' });
    a.track('workspace_switched');
    await settle();
    expect(posthog.init).not.toHaveBeenCalled();
  });

  it('holds events until the user is known, then sends them identified', async () => {
    const a = await loadTrack();
    a.track('workspace_switched');
    await settle();
    expect(posthog.init).not.toHaveBeenCalled();

    a.setAnalyticsSubject({ kind: 'user', id: 'user_1', optedOut: false });
    await settle();
    expect(posthog.init).toHaveBeenCalledTimes(1);
    expect(posthog.identify).toHaveBeenCalledWith('user_1');
    expect(posthog.capture).toHaveBeenCalledWith(
      'workspace_switched',
      expect.objectContaining({ platform: 'web', app_version: expect.any(String) })
    );
  });

  it('labels the Android app as its own platform', async () => {
    vi.stubGlobal('Capacitor', { isNativePlatform: () => true });
    try {
      const a = await loadTrack();
      a.setAnalyticsSubject({ kind: 'user', id: 'user_1', optedOut: false });
      a.track('workspace_switched');
      await settle();
      expect(posthog.capture).toHaveBeenCalledWith(
        'workspace_switched',
        expect.objectContaining({ platform: 'android_app' })
      );
    } finally {
      vi.stubGlobal('Capacitor', undefined);
    }
  });

  it('sends the cancel reason, has_note and the note', async () => {
    const a = await loadTrack();
    a.setAnalyticsSubject({ kind: 'user', id: 'user_1', optedOut: false });
    a.trackSubscriptionCanceled('other', '  My bank is too slow  ');
    a.trackSubscriptionCanceled('too_expensive');
    await settle();
    expect(posthog.capture).toHaveBeenCalledWith(
      'Subscription Canceled',
      expect.objectContaining({ reason: 'other', has_note: 'yes', note: 'My bank is too slow' })
    );
    const second = posthog.capture.mock.calls.find(
      ([name, props]) => name === 'Subscription Canceled' && props.reason === 'too_expensive'
    );
    expect(second?.[1]).toMatchObject({ has_note: 'no' });
    expect(second?.[1]).not.toHaveProperty('note');
  });

  it('initializes cookieless with everything automatic off', async () => {
    const a = await loadTrack();
    a.setAnalyticsSubject({ kind: 'anonymous' });
    await settle();
    const config = posthog.init.mock.calls[0][1];
    expect(config).toMatchObject({
      persistence: 'memory',
      autocapture: false,
      capture_pageview: false,
      capture_exceptions: false,
      disable_session_recording: true,
      disable_surveys: true,
      capture_heatmaps: false,
      capture_dead_clicks: false,
      advanced_disable_flags: true,
    });
    expect(posthog.identify).not.toHaveBeenCalled();
  });

  it('an opted-out user sends nothing, including what was queued', async () => {
    const a = await loadTrack();
    a.track('workspace_switched');
    a.setAnalyticsSubject({ kind: 'user', id: 'user_1', optedOut: true });
    a.track('account_closed');
    await settle();
    expect(posthog.init).not.toHaveBeenCalled();
    expect(posthog.capture).not.toHaveBeenCalled();
    expect(a.isAnalyticsDisabled()).toBe(true);
  });

  it('honours a server opt-out that arrives mid-session', async () => {
    const a = await loadTrack();
    a.setAnalyticsSubject({ kind: 'user', id: 'user_1', optedOut: false });
    a.track('workspace_switched');
    await settle();
    expect(posthog.capture).toHaveBeenCalledTimes(1);

    a.setAnalyticsOptOut(true);
    a.track('account_closed');
    a.trackPageView('/budgeting');
    await settle();
    expect(posthog.capture).toHaveBeenCalledTimes(1);
    expect(posthog.reset).toHaveBeenCalled();
  });

  it('ignores an old local opt-out: only the server flag counts', async () => {
    localStorage.setItem('budgero:analytics_consent', 'denied');
    localStorage.setItem('budgero:analytics_disabled', '1');
    const a = await loadTrack();
    a.setAnalyticsSubject({ kind: 'user', id: 'user_1', optedOut: false });
    a.track('workspace_switched');
    await settle();
    expect(posthog.capture).toHaveBeenCalledWith('workspace_switched', expect.anything());
  });

  it('boot cleanup removes old PostHog and Klaro storage', async () => {
    localStorage.setItem('ph_phc_test_posthog', '{"distinct_id":"x"}');
    localStorage.setItem('klaro', '{"posthog":true}');
    localStorage.setItem('budgero:analytics_consent', 'granted');
    const a = await loadTrack();
    a.initAnalytics();
    expect(localStorage.getItem('ph_phc_test_posthog')).toBeNull();
    expect(localStorage.getItem('klaro')).toBeNull();
    expect(localStorage.getItem('budgero:analytics_consent')).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// before_send scrubbing
// ---------------------------------------------------------------------------

describe('scrubOutgoing', () => {
  it('drops events outside the registry', async () => {
    const { scrubOutgoing } = await loadTrack();
    expect(scrubOutgoing({ event: '$autocapture', properties: {} } as CaptureResult)).toBeNull();
    expect(scrubOutgoing({ event: '$rageclick', properties: {} } as CaptureResult)).toBeNull();
  });

  it('strips person props, referrers and raw URLs', async () => {
    const { scrubOutgoing } = await loadTrack();
    window.history.replaceState(null, '', '/accounts/42?q=rent#x');
    const out = scrubOutgoing({
      event: 'workspace_switched',
      properties: {
        $current_url: 'https://my.budgero.app/accounts/42?q=rent',
        $referrer: 'https://mail.example.com/inbox/123',
        $initial_referring_domain: 'mail.example.com',
        utm_source: 'newsletter',
        title: 'Rent — Budgero',
        $set: { email: 'a@b.c' },
        $set_once: { $initial_current_url: 'x' },
        platform: 'web',
      },
      $set: { email: 'a@b.c' },
    } as unknown as CaptureResult) as unknown as Record<string, Record<string, unknown>>;
    const json = JSON.stringify(out);
    expect(json).not.toContain('42');
    expect(json).not.toContain('q=rent');
    expect(json).not.toContain('example.com');
    expect(json).not.toContain('a@b.c');
    expect(out.properties.$pathname).toBe('/accounts/:accountId');
    expect(out.properties.platform).toBe('web');
    expect(out.$set).toBeUndefined();

    const pageview = scrubOutgoing({
      event: '$pageview',
      properties: { $pathname: '/reports/dashboards/:dashboardId', $current_url: 'x?y=1' },
    } as unknown as CaptureResult) as unknown as Record<string, Record<string, unknown>>;
    expect(pageview.properties.$pathname).toBe('/reports/dashboards/:dashboardId');
    window.history.replaceState(null, '', '/');
  });
});
