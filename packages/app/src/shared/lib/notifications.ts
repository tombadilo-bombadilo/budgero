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
    // showNotification() instead"), so prefer the service worker. The
    // constructor stays as the fallback for desktop pages without one.
    const registration = await getServiceWorkerRegistration();
    if (registration) {
      await registration.showNotification(title, webOptions);
      return true;
    }

    new Notification(title, webOptions);
    return true;
  } catch (error) {
    console.warn('[Notifications] Failed to send notification', error);
    return false;
  }
}

async function getServiceWorkerRegistration(): Promise<ServiceWorkerRegistration | undefined> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    return undefined;
  }
  try {
    const registration = await navigator.serviceWorker.getRegistration();
    return registration && typeof registration.showNotification === 'function'
      ? registration
      : undefined;
  } catch {
    return undefined;
  }
}
