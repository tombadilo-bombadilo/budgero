import { sendNotification } from './notifications';

describe('sendNotification', () => {
  const originalNotification = globalThis.Notification;
  const originalServiceWorker = Object.getOwnPropertyDescriptor(navigator, 'serviceWorker');

  function installNotification(constructorThrows: boolean) {
    const ctor = vi.fn(function () {
      if (constructorThrows) {
        // What Android Chrome does for page-created notifications.
        throw new TypeError(
          'Illegal constructor. Use ServiceWorkerRegistration.showNotification() instead.'
        );
      }
    }) as unknown as typeof Notification;
    Object.defineProperty(ctor, 'permission', { value: 'granted', configurable: true });
    globalThis.Notification = ctor;
    return ctor;
  }

  function installServiceWorker(registration: Partial<ServiceWorkerRegistration> | undefined) {
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: { getRegistration: vi.fn().mockResolvedValue(registration) },
    });
  }

  afterEach(() => {
    globalThis.Notification = originalNotification;
    if (originalServiceWorker)
      Object.defineProperty(navigator, 'serviceWorker', originalServiceWorker);
    else delete (navigator as { serviceWorker?: unknown }).serviceWorker;
  });

  it('shows the notification through the service worker (Android Chrome)', async () => {
    const ctor = installNotification(true);
    const showNotification = vi.fn().mockResolvedValue(undefined);
    installServiceWorker({ showNotification });

    await expect(sendNotification('Rent is due', { body: 'Today' })).resolves.toBe(true);
    expect(showNotification).toHaveBeenCalledWith('Rent is due', { body: 'Today' });
    expect(ctor).not.toHaveBeenCalled();
  });

  it('falls back to the Notification constructor without a service worker', async () => {
    const ctor = installNotification(false);
    installServiceWorker(undefined);

    await expect(sendNotification('Rent is due')).resolves.toBe(true);
    expect(ctor).toHaveBeenCalledWith('Rent is due', {});
  });
});
