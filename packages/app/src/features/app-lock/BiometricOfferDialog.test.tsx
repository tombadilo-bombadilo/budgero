import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

import {
  BIOMETRIC_OFFER_KEY,
  requestBiometricOffer,
  useBiometricOfferStore,
} from '@shared/lib/native/biometric-unlock';

import { BiometricOfferDialog } from './BiometricOfferDialog';

const { status, storeSecret } = vi.hoisted(() => ({
  status: { value: { available: true, enabled: false } },
  storeSecret: vi.fn(),
}));

vi.mock('@shared/lib/native/capacitor', () => ({
  isNativeApp: () => true,
  getBiometricStatus: () => Promise.resolve(status.value),
  storeBiometricSecret: storeSecret,
}));

vi.mock('@shared/lib/crypto', () => ({
  MasterPasswordManager: { get: () => Promise.resolve('correct horse') },
}));

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const title = () => screen.queryByText('Use fingerprint to unlock?');

describe('BiometricOfferDialog', () => {
  afterEach(() => {
    status.value = { available: true, enabled: false };
    window.localStorage.clear();
    useBiometricOfferStore.setState({ requested: false });
    storeSecret.mockReset();
  });

  it('stays hidden until a master-password unlock asks for it', () => {
    render(<BiometricOfferDialog />);
    expect(title()).not.toBeInTheDocument();
  });

  it('offers fingerprint unlock and turns it on', async () => {
    storeSecret.mockResolvedValue({ kind: 'ok' });
    render(<BiometricOfferDialog />);
    act(() => requestBiometricOffer());
    await waitFor(() => expect(title()).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: 'Use fingerprint' }));
    await waitFor(() => expect(title()).not.toBeInTheDocument());
    expect(storeSecret).toHaveBeenCalledWith('correct horse', expect.any(Object));
    expect(window.localStorage.getItem(BIOMETRIC_OFFER_KEY)).not.toBeNull();
  });

  it('remembers "Not now" and never asks again', async () => {
    render(<BiometricOfferDialog />);
    act(() => requestBiometricOffer());
    await waitFor(() => expect(title()).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    await waitFor(() => expect(title()).not.toBeInTheDocument());
    expect(storeSecret).not.toHaveBeenCalled();

    act(() => requestBiometricOffer());
    expect(useBiometricOfferStore.getState().requested).toBe(false);
  });

  it('does not offer it when fingerprint unlock is already on', async () => {
    status.value = { available: true, enabled: true };
    render(<BiometricOfferDialog />);
    act(() => requestBiometricOffer());
    await waitFor(() => expect(useBiometricOfferStore.getState().requested).toBe(false));
    expect(title()).not.toBeInTheDocument();
  });

  it('does not offer it on a phone without a fingerprint', async () => {
    status.value = { available: false, enabled: false };
    render(<BiometricOfferDialog />);
    act(() => requestBiometricOffer());
    await waitFor(() => expect(useBiometricOfferStore.getState().requested).toBe(false));
    expect(title()).not.toBeInTheDocument();
    expect(window.localStorage.getItem(BIOMETRIC_OFFER_KEY)).toBeNull();
  });
});
