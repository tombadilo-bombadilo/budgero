import {
  BIOMETRIC_OFFER_KEY,
  enableBiometricUnlock,
  finishBiometricOffer,
  requestBiometricOffer,
  skipBiometricOffer,
  useBiometricOfferStore,
} from './biometric-unlock';

const { native, storeSecret, masterPassword } = vi.hoisted(() => ({
  native: { value: true },
  storeSecret: vi.fn(),
  masterPassword: { value: 'correct horse' as string | null },
}));

vi.mock('./capacitor', () => ({
  isNativeApp: () => native.value,
  storeBiometricSecret: storeSecret,
}));

vi.mock('@shared/lib/crypto', () => ({
  MasterPasswordManager: { get: () => Promise.resolve(masterPassword.value) },
}));

const texts = { title: 'Turn on', cancel: 'Cancel' };

afterEach(() => {
  native.value = true;
  masterPassword.value = 'correct horse';
  window.localStorage.clear();
  useBiometricOfferStore.setState({ requested: false });
  storeSecret.mockReset();
});

describe('biometric offer', () => {
  it('asks for the offer in the Android app', () => {
    requestBiometricOffer();
    expect(useBiometricOfferStore.getState().requested).toBe(true);
  });

  it('never asks on the web', () => {
    native.value = false;
    requestBiometricOffer();
    expect(useBiometricOfferStore.getState().requested).toBe(false);
  });

  it('never asks again once answered on this device', () => {
    requestBiometricOffer();
    finishBiometricOffer();
    expect(window.localStorage.getItem(BIOMETRIC_OFFER_KEY)).not.toBeNull();
    requestBiometricOffer();
    expect(useBiometricOfferStore.getState().requested).toBe(false);
  });

  it('asks again later when the phone could not use it yet', () => {
    requestBiometricOffer();
    skipBiometricOffer();
    expect(window.localStorage.getItem(BIOMETRIC_OFFER_KEY)).toBeNull();
    requestBiometricOffer();
    expect(useBiometricOfferStore.getState().requested).toBe(true);
  });
});

describe('enableBiometricUnlock', () => {
  it('stores the unlocked master password behind the fingerprint', async () => {
    storeSecret.mockResolvedValue({ kind: 'ok' });
    await expect(enableBiometricUnlock(texts)).resolves.toBe('ok');
    expect(storeSecret).toHaveBeenCalledWith('correct horse', texts);
  });

  it('needs an unlocked master password', async () => {
    masterPassword.value = null;
    await expect(enableBiometricUnlock(texts)).resolves.toBe('no-password');
    expect(storeSecret).not.toHaveBeenCalled();
  });

  it('reports a cancelled or failed fingerprint check', async () => {
    storeSecret.mockResolvedValueOnce({ kind: 'canceled' });
    await expect(enableBiometricUnlock(texts)).resolves.toBe('canceled');
    storeSecret.mockResolvedValueOnce({ kind: 'failed', message: 'no' });
    await expect(enableBiometricUnlock(texts)).resolves.toBe('failed');
  });
});
