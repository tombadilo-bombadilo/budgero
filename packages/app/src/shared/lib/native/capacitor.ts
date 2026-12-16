/**
 * Access to the Android app shell (Capacitor) from the web app.
 *
 * The app loads my.budgero.app inside a native WebView, and Capacitor injects
 * `window.Capacitor` with proxies for the native plugins. The web bundle does
 * not depend on @capacitor/* packages: on the web these helpers report "not
 * native" and do nothing.
 */

import { t } from '@lingui/core/macro';

interface GoogleSignInPlugin {
  signIn(): Promise<{ idToken: string }>;
}

export interface PromptTexts {
  title: string;
  subtitle?: string;
  cancel: string;
}

interface BiometricVaultPlugin {
  isAvailable(): Promise<{ available: boolean; enrolled: boolean }>;
  hasSecret(): Promise<{ stored: boolean }>;
  store(options: PromptTexts & { secret: string }): Promise<void>;
  unlock(options: PromptTexts): Promise<{ secret: string }>;
  clear(): Promise<void>;
}

interface ListenerHandle {
  remove: () => Promise<void>;
}

interface AppShellPlugin {
  takeLaunchIntent(): Promise<{ intent: string | null }>;
  setStatusBarColor(options: { color: string }): Promise<void>;
  openServerPicker?(): Promise<void>;
  addListener(
    event: 'shortcut',
    listener: (data: { intent: string }) => void
  ): ListenerHandle | Promise<ListenerHandle>;
}

interface SystemBarsPlugin {
  setStyle(options: { style: 'DARK' | 'LIGHT' | 'DEFAULT' }): Promise<void>;
}

export interface NativeNotification {
  id: number;
  title: string;
  body: string;
  /** ISO time; left out = show now. */
  schedule?: { at: string; allowWhileIdle?: boolean };
}

type NativePermission = 'granted' | 'denied' | 'prompt' | 'prompt-with-rationale';

interface LocalNotificationsPlugin {
  checkPermissions(): Promise<{ display: NativePermission }>;
  requestPermissions(): Promise<{ display: NativePermission }>;
  schedule(options: { notifications: NativeNotification[] }): Promise<unknown>;
  cancel(options: { notifications: { id: number }[] }): Promise<void>;
}

interface HapticsPlugin {
  impact(options: { style: 'LIGHT' | 'MEDIUM' | 'HEAVY' }): Promise<void>;
  notification(options: { type: 'SUCCESS' | 'WARNING' | 'ERROR' }): Promise<void>;
  selectionStart(): Promise<void>;
  selectionChanged(): Promise<void>;
  selectionEnd(): Promise<void>;
}

export interface PlayPlan {
  /** Base plan in Play Console. */
  id: string;
  priceMicros: number;
  currency: string;
  priceFormatted: string;
  /** ISO 8601 billing period, e.g. P1M. */
  period: string;
}

interface PlayPurchase {
  purchaseToken: string;
  /** Not paid yet (e.g. cash payment). */
  pending: boolean;
  productIds: string[];
}

interface PlayBillingPlugin {
  getPlans(options: { productId: string }): Promise<{ plans: PlayPlan[] }>;
  purchase(options: {
    productId: string;
    planId: string;
    accountId: string;
    oldPurchaseToken?: string;
  }): Promise<PlayPurchase>;
  getPurchases(): Promise<{ purchases: PlayPurchase[] }>;
  openSubscriptions(options: { productId?: string }): Promise<void>;
}

interface CapacitorGlobal {
  isNativePlatform?: () => boolean;
  Plugins?: {
    GoogleSignIn?: GoogleSignInPlugin;
    BiometricVault?: BiometricVaultPlugin;
    AppShell?: AppShellPlugin;
    SystemBars?: SystemBarsPlugin;
    LocalNotifications?: LocalNotificationsPlugin;
    Haptics?: HapticsPlugin;
    PlayBilling?: PlayBillingPlugin;
  };
}

function capacitor(): CapacitorGlobal | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as Window & { Capacitor?: CapacitorGlobal }).Capacitor;
}

/** True inside the Budgero Android app. */
export function isNativeApp(): boolean {
  return capacitor()?.isNativePlatform?.() === true;
}

/** True when the app shell offers native Sign in with Google. */
export function hasNativeGoogleSignIn(): boolean {
  return isNativeApp() && !!capacitor()?.Plugins?.GoogleSignIn;
}

export type NativeGoogleSignInResult =
  { kind: 'token'; idToken: string } | { kind: 'canceled' } | { kind: 'no-account' };

/**
 * Shows Android's Google account picker (Credential Manager) and returns a
 * Google ID token for Clerk. Throws on any other failure.
 */
export async function nativeGoogleSignIn(): Promise<NativeGoogleSignInResult> {
  const plugin = capacitor()?.Plugins?.GoogleSignIn;
  if (!plugin) throw new Error('Native Google sign-in is not available');
  try {
    const { idToken } = await plugin.signIn();
    return { kind: 'token', idToken };
  } catch (error) {
    const code = (error as { code?: string } | null)?.code;
    if (code === 'CANCELED') return { kind: 'canceled' };
    if (code === 'NO_CREDENTIAL') return { kind: 'no-account' };
    throw error;
  }
}

/* ------------------------------------------------------------------ */
/* Fingerprint unlock                                                  */
/* ------------------------------------------------------------------ */

function biometricVault(): BiometricVaultPlugin | undefined {
  return isNativeApp() ? capacitor()?.Plugins?.BiometricVault : undefined;
}

/** True when the app shell can keep the master password behind a fingerprint. */
export function hasBiometricVault(): boolean {
  return !!biometricVault();
}

export interface BiometricStatus {
  /** The phone has a fingerprint sensor with a fingerprint set up. */
  available: boolean;
  /** A master password is stored behind the fingerprint. */
  enabled: boolean;
}

export async function getBiometricStatus(): Promise<BiometricStatus> {
  const vault = biometricVault();
  if (!vault) return { available: false, enabled: false };
  try {
    const [{ available }, { stored }] = await Promise.all([vault.isAvailable(), vault.hasSecret()]);
    return { available, enabled: available && stored };
  } catch {
    return { available: false, enabled: false };
  }
}

type BiometricFailure =
  | { kind: 'canceled' }
  /** Fingerprints changed on the phone; the stored copy was removed. */
  | { kind: 'invalidated' }
  | { kind: 'failed'; message: string };
export type BiometricStoreResult = { kind: 'ok' } | BiometricFailure;
export type BiometricUnlockResult = { kind: 'ok'; secret: string } | BiometricFailure;

function biometricFailure(error: unknown): BiometricFailure {
  const { code, message } = (error ?? {}) as { code?: string; message?: string };
  if (code === 'CANCELED') return { kind: 'canceled' };
  if (code === 'INVALIDATED' || code === 'NOT_STORED') return { kind: 'invalidated' };
  return { kind: 'failed', message: message || t`Fingerprint check failed` };
}

/** Asks for a fingerprint and stores the master password behind it. */
export async function storeBiometricSecret(
  secret: string,
  texts: PromptTexts
): Promise<BiometricStoreResult> {
  const vault = biometricVault();
  if (!vault) return { kind: 'failed', message: t`Fingerprint unlock is not available` };
  try {
    await vault.store({ secret, ...texts });
    return { kind: 'ok' };
  } catch (error) {
    return biometricFailure(error);
  }
}

/** Asks for a fingerprint and returns the stored master password. */
export async function unlockBiometricSecret(texts: PromptTexts): Promise<BiometricUnlockResult> {
  const vault = biometricVault();
  if (!vault) return { kind: 'failed', message: t`Fingerprint unlock is not available` };
  try {
    const { secret } = await vault.unlock(texts);
    return { kind: 'ok', secret };
  } catch (error) {
    return biometricFailure(error);
  }
}

/** Removes the stored copy. Safe to call on the web (does nothing). */
export async function clearBiometricSecret(): Promise<void> {
  try {
    await biometricVault()?.clear();
  } catch {
    /* no-op */
  }
}

/* ------------------------------------------------------------------ */
/* App shortcuts and status bar                                        */
/* ------------------------------------------------------------------ */

/**
 * Reports app shortcuts (long-press on the app icon) as startup intents, e.g.
 * `new-transaction`: the one that opened the app, then later ones while it
 * runs. Returns a function that stops listening.
 */
export function onNativeShortcut(handler: (intent: string) => void): () => void {
  const shell = isNativeApp() ? capacitor()?.Plugins?.AppShell : undefined;
  if (!shell) return () => {};
  let stopped = false;
  let remove: (() => Promise<void>) | undefined;
  void shell
    .takeLaunchIntent()
    .then(({ intent }) => {
      if (intent && !stopped) handler(intent);
    })
    .catch(() => {});
  // The injected plugin proxy returns the handle directly, not a promise.
  void Promise.resolve(
    shell.addListener('shortcut', ({ intent }) => {
      if (intent && !stopped) handler(intent);
    })
  )
    .then((handle) => {
      if (stopped) void handle.remove();
      else remove = handle.remove;
    })
    .catch(() => {});
  return () => {
    stopped = true;
    void remove?.();
  };
}

let statusBarSeq = 0;

/**
 * Paints the band behind the Android status bar in `color` (#rrggbb) and
 * picks dark or light status bar icons to match.
 *
 * Capacitor's SystemBars.setStyle() resets the window DecorView background back
 * to the Android theme's windowBackground (dark in system night mode), which
 * flashes behind the keyboard while it animates in. Apply the style first and
 * paint the surface colour afterwards so the app colour always wins.
 */
export function setNativeStatusBar(color: string, darkBackground: boolean): void {
  if (!isNativeApp()) return;
  const plugins = capacitor()?.Plugins;
  const seq = ++statusBarSeq;
  const applyColor = () => {
    if (seq !== statusBarSeq) return;
    void plugins?.AppShell?.setStatusBarColor({ color }).catch(() => {});
  };
  const styleCall = plugins?.SystemBars?.setStyle({ style: darkBackground ? 'DARK' : 'LIGHT' });
  if (styleCall) {
    void Promise.resolve(styleCall)
      .catch(() => {})
      .finally(applyColor);
  } else {
    applyColor();
  }
}

/**
 * True if the app can show its "Server" dialog (Budgero Cloud or a
 * self-hosted server). The dialog is part of the Android shell.
 */
export function hasServerPicker(): boolean {
  return isNativeApp() && Boolean(capacitor()?.Plugins?.AppShell);
}

/** Opens the "Server" dialog. The app restarts if the user picks another server. */
export function openServerPicker(): void {
  if (!isNativeApp()) return;
  // Absent in the first test builds of the app.
  void capacitor()
    ?.Plugins?.AppShell?.openServerPicker?.()
    .catch(() => {});
}

/* ------------------------------------------------------------------ */
/* Notifications                                                       */
/* ------------------------------------------------------------------ */

/** Android notifications (also fire when the app is closed), if in the app. */
export function nativeNotifications(): LocalNotificationsPlugin | undefined {
  return isNativeApp() ? capacitor()?.Plugins?.LocalNotifications : undefined;
}

/* ------------------------------------------------------------------ */
/* Haptics                                                             */
/* ------------------------------------------------------------------ */

/** The phone's vibration motor, if in the app. */
export function nativeHaptics(): HapticsPlugin | undefined {
  return isNativeApp() ? capacitor()?.Plugins?.Haptics : undefined;
}

/* ------------------------------------------------------------------ */
/* Google Play subscriptions                                           */
/* ------------------------------------------------------------------ */

/** Google Play purchases, if in an app version that has them. */
export function playBilling(): PlayBillingPlugin | undefined {
  return isNativeApp() ? capacitor()?.Plugins?.PlayBilling : undefined;
}

/** Opens the Play store page where the user manages the subscription. */
export async function openPlaySubscriptions(productId?: string): Promise<void> {
  const billing = playBilling();
  if (!billing) throw new Error('Google Play is not available');
  await billing.openSubscriptions({ productId });
}
