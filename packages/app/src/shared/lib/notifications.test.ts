import { SERVICE_WORKER_READY_TIMEOUT_MS, sendNotification } from './notifications';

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

  function installServiceWorker(
    registration: Partial<ServiceWorkerRegistration> | undefined,
    ready: Promise<Partial<ServiceWorkerRegistration>> = new Promise(() => {})
  ) {
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: { getRegistration: vi.fn().mockResolvedValue(registration), ready },
    });
  }

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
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

  it('waits for a service worker that is still starting', async () => {
    const ctor = installNotification(true);
    const showNotification = vi.fn().mockResolvedValue(undefined);
    let resolveReady: (value: Partial<ServiceWorkerRegistration>) => void = () => {};
    const ready = new Promise<Partial<ServiceWorkerRegistration>>((resolve) => {
      resolveReady = resolve;
    });
    installServiceWorker(undefined, ready);

    const result = sendNotification('Rent is due');
    resolveReady({ showNotification });

    await expect(result).resolves.toBe(true);
    expect(showNotification).toHaveBeenCalledWith('Rent is due', {});
    expect(ctor).not.toHaveBeenCalled();
  });

  it('uses the constructor when no service worker starts in time', async () => {
    vi.useFakeTimers();
    const ctor = installNotification(false);
    installServiceWorker(undefined);

    const result = sendNotification('Rent is due');
    await vi.advanceTimersByTimeAsync(SERVICE_WORKER_READY_TIMEOUT_MS);

    await expect(result).resolves.toBe(true);
    expect(ctor).toHaveBeenCalledWith('Rent is due', {});
  });

  it('gives up quietly where the constructor is not allowed', async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    installNotification(true);
    installServiceWorker(undefined);

    const result = sendNotification('Rent is due');
    await vi.advanceTimersByTimeAsync(SERVICE_WORKER_READY_TIMEOUT_MS);

    await expect(result).resolves.toBe(false);
    expect(warn).not.toHaveBeenCalled();
  });

  it('does not wait when the browser has no service worker support', async () => {
    const ctor = installNotification(false);
    delete (navigator as { serviceWorker?: unknown }).serviceWorker;

    await expect(sendNotification('Rent is due')).resolves.toBe(true);
    expect(ctor).toHaveBeenCalledTimes(1);
  });
});
