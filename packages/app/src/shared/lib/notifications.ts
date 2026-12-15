import { nativeNotifications } from '@shared/lib/native/capacitor';

type Permission = NotificationPermission | 'unsupported';

function fromNative(display: string): NotificationPermission {
  if (display === 'granted') return 'granted';
  if (display === 'denied') return 'denied';
  return 'default';
}

/**
 * Synchronous read. In the Android app the real state is only known
 * asynchronously, so this reports 'default' there: use
 * {@link readNotificationPermission} for the real value.
 */
export function getNotificationPermission(): Permission {
  if (nativeNotifications()) return 'default';
  if (typeof Notification === 'undefined') {
    return 'unsupported';
  }
  return Notification.permission;
}

export async function readNotificationPermission(): Promise<Permission> {
  const native = nativeNotifications();
  if (!native) return getNotificationPermission();
  try {
    return fromNative((await native.checkPermissions()).display);
  } catch {
    return 'unsupported';
  }
}

export async function requestNotificationPermission(): Promise<Permission> {
  const native = nativeNotifications();
  if (native) {
    try {
      const current = fromNative((await native.checkPermissions()).display);
      if (current === 'granted') return current;
      return fromNative((await native.requestPermissions()).display);
    } catch {
      return 'unsupported';
    }
  }
  if (typeof Notification === 'undefined') {
    return 'unsupported';
  }
  if (Notification.permission === 'default') {
    return await Notification.requestPermission();
  }
  return Notification.permission;
}

export async function sendNotification(
  title: string,
  options: NotificationOptions & { id?: number } = {}
): Promise<boolean> {
  try {
    const native = nativeNotifications();
    if (native) {
      const id = options.id ?? Math.floor(Date.now() / 1000);
      await native.schedule({ notifications: [{ id, title, body: options.body ?? '' }] });
      return true;
    }

    if (typeof Notification === 'undefined') {
      return false;
    }

    if (Notification.permission !== 'granted') {
      return false;
    }

    const { id: _id, ...webOptions } = options;

    // Android Chrome (and installed PWAs) refuse `new Notification()` with a
    // TypeError ("Illegal constructor. Use ServiceWorkerRegistration.
    // showNotification() instead"), so prefer the service worker. Right after
    // a page load the worker may not be registered yet, so wait for it.
    const registration = await getServiceWorkerRegistration();
    if (registration) {
      await registration.showNotification(title, webOptions);
      return true;
    }

    return showPageNotification(title, webOptions);
  } catch (error) {
    console.warn('[Notifications] Failed to send notification', error);
    return false;
  }
}

/** How long to wait for a service worker that is still starting. */
export const SERVICE_WORKER_READY_TIMEOUT_MS = 3000;

/**
 * The page-level constructor is the fallback for desktop pages without a
 * service worker. Browsers that only allow worker notifications (Android
 * Chrome) throw a TypeError: that is expected, not an error to report.
 */
function showPageNotification(title: string, options: NotificationOptions): boolean {
  try {
    new Notification(title, options);
    return true;
  } catch (error) {
    if (error instanceof TypeError) return false;
    throw error;
  }
}

function usableRegistration(
  registration: ServiceWorkerRegistration | undefined | null
): ServiceWorkerRegistration | undefined {
  return registration && typeof registration.showNotification === 'function'
    ? registration
    : undefined;
}

async function getServiceWorkerRegistration(): Promise<ServiceWorkerRegistration | undefined> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    return undefined;
  }
  const container = navigator.serviceWorker;
  try {
    const registration = usableRegistration(await container.getRegistration());
    if (registration) return registration;
  } catch {
    // Fall through to `ready`.
  }
  if (!container.ready) return undefined;

  // `ready` never settles on a page without a worker, so cap the wait.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), SERVICE_WORKER_READY_TIMEOUT_MS);
  });
  try {
    return usableRegistration(
      await Promise.race([container.ready.catch(() => undefined), timeout])
    );
  } finally {
    clearTimeout(timer);
  }
}
