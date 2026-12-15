/**
 * Android app: turning on fingerprint unlock, and the one-time offer to do so
 * after the user typed the master password.
 */
import { t } from '@lingui/core/macro';
import { toast } from 'sonner';
import { create } from 'zustand';

import { MasterPasswordManager } from '@shared/lib/crypto';

import { isNativeApp, storeBiometricSecret, type PromptTexts } from './capacitor';

export type EnableBiometricResult = 'ok' | 'canceled' | 'no-password' | 'failed';

/** Stores the unlocked master password behind the fingerprint. */
export async function enableBiometricUnlock(texts: PromptTexts): Promise<EnableBiometricResult> {
  const password = await MasterPasswordManager.get();
  if (!password) return 'no-password';
  const result = await storeBiometricSecret(password, texts);
  if (result.kind === 'ok') return 'ok';
  if (result.kind === 'canceled') return 'canceled';
  return 'failed';
}

/**
 * The Settings switch and the offer dialog: asks for the fingerprint and tells
 * the user how it went.
 */
export async function turnOnFingerprintUnlock(): Promise<EnableBiometricResult> {
  const result = await enableBiometricUnlock({
    title: t`Turn on fingerprint unlock`,
    subtitle: t`Confirm with your fingerprint`,
    cancel: t`Cancel`,
  });
  if (result === 'ok') toast.success(t`Fingerprint unlock is on`);
  else if (result === 'no-password')
    toast.error(t`Unlock Budgero with your master password first, then try again.`);
  else if (result === 'failed') toast.error(t`Could not turn on fingerprint unlock`);
  return result;
}

/** Set once the offer was answered on this device: it never shows again. */
export const BIOMETRIC_OFFER_KEY = 'budgero_biometric_offer_v1';

function offerAnswered(): boolean {
  try {
    return window.localStorage.getItem(BIOMETRIC_OFFER_KEY) !== null;
  } catch {
    return true;
  }
}

interface BiometricOfferState {
  requested: boolean;
}

export const useBiometricOfferStore = create<BiometricOfferState>(() => ({ requested: false }));

/**
 * Call after a successful master-password unlock. In the Android app, unless
 * the offer was already answered on this device, asks the offer dialog to
 * check the phone and show itself.
 */
export function requestBiometricOffer(): void {
  if (!isNativeApp() || offerAnswered()) return;
  useBiometricOfferStore.setState({ requested: true });
}

/** The phone cannot use it now (no fingerprint set up): ask again later. */
export function skipBiometricOffer(): void {
  useBiometricOfferStore.setState({ requested: false });
}

/** The offer was answered (or is not needed): never show it again here. */
export function finishBiometricOffer(): void {
  try {
    window.localStorage.setItem(BIOMETRIC_OFFER_KEY, 'answered');
  } catch {
    /* storage is not available: the offer may show again */
  }
  useBiometricOfferStore.setState({ requested: false });
}
