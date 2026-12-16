import React, { useEffect, useState } from 'react';
import AppRouter from '@/app/router';
import { Toaster as SonnerToaster } from '@shared/ui/sonner';
import { useTouchFocusGuard } from '@shared/lib/touch-focus-guard';
import {
  MutationCache,
  QueryCache,
  QueryClient,
  QueryClientProvider,
  useQueryClient,
} from '@tanstack/react-query';
import { captureAppError } from '@shared/lib/analytics/error-capture';
import { toErrorCode } from '@shared/lib/analytics/error-codes';
import { queryRetry, queryRetryDelay } from '@shared/api/query-retry';
import { useRefetchWhenServicesReady } from '@shared/api/useRefetchWhenServicesReady';
import { useStorageFullNotice } from '@/app/storage-full';
import { AppErrorBoundary } from '@app/system/AppErrorBoundary';
import { ThemeProvider } from 'next-themes';
import { RuntimeProvider } from '@shared/runtime/runtime-provider';
import { ReconnectionOverlay } from '@app/system/ReconnectionOverlay';
import { useReconnectionOverlay } from '@shared/hooks/useReconnectionOverlay';
import { CurrencyConversionOverlay } from '@features/currencies/ui/CurrencyConversionOverlay';
import { useUiStore } from '@shared/store/useUiStore';
import { ClerkTokenSetup } from '@app/system/ClerkTokenSetup';
import { useUser } from '@clerk/clerk-react';
import { ClerkSignoutHandler } from '@features/auth/ui/ClerkSignoutHandler';
import { AnalyticsGate } from '@app/system/AnalyticsGate';
import { GlobalUndoHotkeys } from '@app/system/GlobalUndoHotkeys';
import { ThemePresetProvider } from '@shared/contexts/ThemePresetContext';
import { useRecurringNotifications } from '@features/recurring/api/useRecurringNotifications';
import { useOrientationLock } from '@shared/hooks/useOrientationLock';
import { ThemeColorController } from '@app/system/ThemeColorController';
import { ServiceWorkerUpdateProvider } from '@shared/pwa/ServiceWorkerUpdateProvider';
import { UpdateRequiredDialog } from '@shared/pwa/UpdateRequiredDialog';
import { IS_SELF_HOSTABLE_BUILD } from '@shared/lib/env';
import { onNativeShortcut } from '@shared/lib/native/capacitor';
import { AppLockOverlay } from '@features/app-lock/AppLockOverlay';
import { installNativeStatusBarSync } from '@shared/lib/native/status-bar';
import { useSelfHostAuth } from '@shared/model/useSelfHostAuth';
import { setGlobalTokenGetter } from '@shared/lib/clerk-token-manager';
import { getRuntime } from '@shared/runtime/global';
import { ChatBubble } from '@features/chat/ui/ChatBubble';
import { useChatStore } from '@features/chat/model/useChatStore';
import { lazyPage } from '@/app/lazy-page';
import { TooltipProvider } from '@shared/ui/tooltip';
import { UserPreferencesSync } from '@app/system/UserPreferencesSync';
import { SyncedPreferencesSync } from '@app/system/SyncedPreferencesSync';
import { ActivityHeartbeat } from '@app/system/ActivityHeartbeat';
import { RateResync } from '@app/system/RateResync';
import { UndatedTransactionsCheck } from '@app/system/UndatedTransactionsCheck';
import { STARTUP_INTENT_KEY } from '@shared/lib/pwa-constants';
import { PersistedCalendarPreferencesProvider } from '@app/system/PersistedCalendarPreferencesProvider';
import { PersistedAppearanceProvider } from '@app/system/PersistedAppearanceProvider';

// The chat panel pulls in the AI SDK, DuckDB, charts and markdown: load it on
// first open, then keep it mounted so a reply keeps streaming while closed.
const ChatPanel = lazyPage(() =>
  import('@features/chat/ui/chat-panel/ChatPanel').then((m) => ({ default: m.ChatPanel }))
);

function LazyChatPanel() {
  const isOpen = useChatStore((state) => state.isOpen);
  const [opened, setOpened] = useState(isOpen);
  if (isOpen && !opened) setOpened(true);
  if (!opened) return null;
  return (
    <React.Suspense fallback={null}>
      <ChatPanel />
    </React.Suspense>
  );
}

const PWA_SHORTCUT_CHANNEL = 'budgero-pwa-shortcut-intent-v1';
const PWA_SHORTCUT_HANDOFF_TIMEOUT_MS = 250;

type ShortcutIntentMessage =
  | { type: 'intent'; from: string; requestId: string; intent: string }
  | { type: 'intent-ack'; from: string; to: string; requestId: string };

function extractIntentFromUrl(rawUrl: string | URL): string | null {
  try {
    const parsed = new URL(
      typeof rawUrl === 'string' ? rawUrl : rawUrl.toString(),
      window.location.origin
    );
    return parsed.searchParams.get('intent');
  } catch {
    return null;
  }
}

function readIntentFromCurrentLocation(): string | null {
  try {
    return new URLSearchParams(window.location.search || '').get('intent');
  } catch {
    return null;
  }
}

function clearIntentFromCurrentLocation(): void {
  try {
    const params = new URLSearchParams(window.location.search || '');
    if (!params.has('intent')) return;
    params.delete('intent');
    const nextSearch = params.toString();
    const nextUrl =
      window.location.pathname + (nextSearch ? `?${nextSearch}` : '') + window.location.hash;
    window.history.replaceState(null, document.title, nextUrl);
  } catch {
    /* no-op */
  }
}

function dispatchStartupIntent(intent: string): void {
  if (!intent) return;
  try {
    window.localStorage.setItem(STARTUP_INTENT_KEY, intent);
  } catch {
    /* no-op */
  }
  window.dispatchEvent(
    new CustomEvent('budgero-startup-intent', {
      detail: { intent },
    })
  );
}

/**
 * Codes that are not bugs: connectivity and session expiry are tracked by
 * their own events, and a query that ran before the database was open is
 * refetched once it is (useRefetchWhenServicesReady).
 */
const NOT_A_BUG = new Set([
  'network',
  'offline',
  'timeout',
  'cancelled',
  'unauthorized',
  'services_not_ready',
]);

/** Report every failed query/mutation once; the hooks keep their own toasts. */
function reportCacheError(
  error: unknown,
  source: 'query' | 'mutation',
  label: unknown,
  meta: Record<string, unknown> | undefined
): void {
  const code = toErrorCode(error);
  if (NOT_A_BUG.has(code)) return;
  const name =
    typeof meta?.label === 'string' ? meta.label : typeof label === 'string' ? label : undefined;
  captureAppError(error, {
    source,
    handled: true,
    component: name ? `${source}:${name}` : source,
    code,
  });
}

const queryClient = new QueryClient({
  queryCache: new QueryCache({
    onError: (error, query) => reportCacheError(error, 'query', query.queryKey[0], query.meta),
  }),
  mutationCache: new MutationCache({
    onError: (error, _variables, _context, mutation) =>
      reportCacheError(error, 'mutation', mutation.options.mutationKey?.[0], mutation.meta),
  }),
  defaultOptions: {
    queries: {
      retry: queryRetry,
      retryDelay: queryRetryDelay,
      refetchOnWindowFocus: false,
      staleTime: 5 * 60 * 1000, // 5 minutes
      networkMode: 'offlineFirst', // Offline-first
      refetchOnReconnect: true, // Refetch when connection is restored
    },
    mutations: {
      retry: 0,
      networkMode: 'always', // Support offline writes
    },
  },
});

// Suppress the automatic browser prompt so we can trigger it via our UI
if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e: Event) => {
    const promptEvent = e as BeforeInstallPromptEvent;
    promptEvent.preventDefault();
    window.deferredPrompt = promptEvent;
  });
}

function App() {
  useOrientationLock();
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const instanceId = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
    const pendingHandoffs = new Map<string, number>();
    const isStandalone =
      window.matchMedia?.('(display-mode: standalone)')?.matches ||
      ((window.navigator as Navigator & { standalone?: boolean }).standalone ?? false);
    const channel =
      typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(PWA_SHORTCUT_CHANNEL) : null;

    const relayOrHandleIntent = (intent: string) => {
      if (!intent) return;
      if (!channel || !isStandalone) {
        dispatchStartupIntent(intent);
        return;
      }

      const requestId = `${instanceId}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
      const timeoutId = window.setTimeout(() => {
        pendingHandoffs.delete(requestId);
        dispatchStartupIntent(intent);
      }, PWA_SHORTCUT_HANDOFF_TIMEOUT_MS);

      pendingHandoffs.set(requestId, timeoutId);
      channel.postMessage({
        type: 'intent',
        from: instanceId,
        requestId,
        intent,
      } satisfies ShortcutIntentMessage);
    };

    const closeIfPossible = () => {
      if (!isStandalone) return;
      try {
        window.close();
      } catch {
        /* no-op */
      }
    };

    if (channel) {
      channel.onmessage = (event: MessageEvent<ShortcutIntentMessage>) => {
        const { data } = event;
        if (!data || typeof data !== 'object') return;

        if (data.type === 'intent') {
          if (data.from === instanceId) return;
          dispatchStartupIntent(data.intent);
          try {
            window.focus();
          } catch {
            /* no-op */
          }
          channel.postMessage({
            type: 'intent-ack',
            from: instanceId,
            to: data.from,
            requestId: data.requestId,
          } satisfies ShortcutIntentMessage);
          return;
        }

        if (data.type === 'intent-ack') {
          if (data.to !== instanceId) return;
          const timeoutId = pendingHandoffs.get(data.requestId);
          if (timeoutId === undefined) return;
          window.clearTimeout(timeoutId);
          pendingHandoffs.delete(data.requestId);
          closeIfPossible();
        }
      };
    }

    const startupIntent = readIntentFromCurrentLocation();
    if (startupIntent) {
      clearIntentFromCurrentLocation();
      relayOrHandleIntent(startupIntent);
    }

    // Android app: shortcuts on the app icon, and the status bar colour.
    const stopShortcuts = onNativeShortcut(dispatchStartupIntent);
    const stopStatusBar = installNativeStatusBarSync();

    const w = window as Window & {
      launchQueue?: {
        setConsumer?: (consumer: (params: { targetURL?: string | URL }) => void) => void;
      };
    };
    if (w.launchQueue?.setConsumer) {
      w.launchQueue.setConsumer((params) => {
        const targetURL = params?.targetURL;
        if (!targetURL) return;
        const intent = extractIntentFromUrl(targetURL);
        if (!intent) return;
        relayOrHandleIntent(intent);
      });
    }

    return () => {
      stopShortcuts();
      stopStatusBar();
      for (const timeoutId of pendingHandoffs.values()) {
        window.clearTimeout(timeoutId);
      }
      pendingHandoffs.clear();
      if (channel) {
        channel.onmessage = null;
        channel.close();
      }
    };
  }, []);
  useEffect(() => {
    if (typeof window !== 'undefined') {
      (window as unknown as { __BUDGERO_APP_VERSION__: string }).__BUDGERO_APP_VERSION__ =
        __APP_VERSION__;
    }
  }, []);

  return (
    <QueryClientProvider client={queryClient}>
      <ServiceWorkerUpdateProvider enabled>
        <UpdateRequiredDialog />
        {IS_SELF_HOSTABLE_BUILD ? (
          <CommonProviders>
            <AppContentSelfHost />
          </CommonProviders>
        ) : (
          <ClerkTokenSetup>
            <CommonProviders>
              <ClerkSignoutHandler />
              <AnalyticsGate />
              <AppContentAuthed />
            </CommonProviders>
          </ClerkTokenSetup>
        )}
      </ServiceWorkerUpdateProvider>
    </QueryClientProvider>
  );
}

/** Provider tree shared by the self-host and SaaS builds (which differ only in the Clerk wrapper). */
function CommonProviders({ children }: { children: React.ReactNode }) {
  return (
    <RuntimeProvider>
      <PersistedCalendarPreferencesProvider>
        <PersistedAppearanceProvider>
          <ThemeProvider attribute="class" defaultTheme="system" enableSystem>
            <ThemePresetProvider>{children}</ThemePresetProvider>
          </ThemeProvider>
        </PersistedAppearanceProvider>
      </PersistedCalendarPreferencesProvider>
    </RuntimeProvider>
  );
}

function AppContentBase({ topSlot }: { topSlot?: React.ReactNode }) {
  useRefetchWhenServicesReady();
  useStorageFullNotice();
  useTouchFocusGuard();
  const { isVisible, phase, hideOverlay } = useReconnectionOverlay();
  const currencyConversion = useUiStore((state) => state.currencyConversion);

  return (
    <TooltipProvider>
      {topSlot}
      <UserPreferencesSync />
      <SyncedPreferencesSync />
      <UndatedTransactionsCheck />
      <ThemeColorController />
      <SonnerToaster />
      {/* SW update prompts handled via ServiceWorkerUpdateProvider */}
      <GlobalUndoHotkeys />
      <AppRouter />
      <AppErrorBoundary name="chat" variant="hidden">
        <ChatBubble />
        <LazyChatPanel />
      </AppErrorBoundary>
      <AppLockOverlay />
      <ReconnectionOverlay isVisible={isVisible} phase={phase} onComplete={hideOverlay} />
      <CurrencyConversionOverlay
        isVisible={currencyConversion.isActive}
        message={currencyConversion.message}
        progress={currencyConversion.progress}
        error={currencyConversion.error}
      />
    </TooltipProvider>
  );
}

function AppContentAuthed() {
  const queryClient = useQueryClient();
  const { user } = useUser();
  useRecurringNotifications();

  // When Clerk's user profile changes, refresh profile
  useEffect(() => {
    if (!user) return;
    void queryClient.invalidateQueries({ queryKey: ['profile'] });
  }, [user, queryClient]);

  return (
    <AppContentBase
      topSlot={
        <>
          <ActivityHeartbeat />
          <RateResync />
        </>
      }
    />
  );
}

function AppContentSelfHost() {
  useEffect(() => {
    // Read the store directly so requests fired in the same commit as a
    // login (before this effect would re-run) still see the fresh token.
    setGlobalTokenGetter(async () => useSelfHostAuth.getState().token || null);
    // A new session token lets a sync socket waiting for one retry now.
    return useSelfHostAuth.subscribe((state, prev) => {
      if (state.token && state.token !== prev.token) getRuntime()?.notifyAuthChanged();
    });
  }, []);
  useRecurringNotifications();

  return <AppContentBase topSlot={<RateResync />} />;
}

export default App;
