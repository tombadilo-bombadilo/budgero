export function getNotificationPermission(): NotificationPermission | 'unsupported' {
  if (typeof Notification === 'undefined') {
    return 'unsupported';
  }
  return Notification.permission;
}

export async function requestNotificationPermission(): Promise<
  NotificationPermission | 'unsupported'
> {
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
  options: NotificationOptions = {}
): Promise<boolean> {
  try {
    if (typeof Notification === 'undefined') {
      return false;
    }

    if (Notification.permission !== 'granted') {
      return false;
    }

    // Android Chrome (and installed PWAs) refuse `new Notification()` with a
    // TypeError ("Illegal constructor. Use ServiceWorkerRegistration.
    // showNotification() instead"), so prefer the service worker. The
    // constructor stays as the fallback for desktop pages without one.
    const registration = await getServiceWorkerRegistration();
    if (registration) {
      await registration.showNotification(title, options);
      return true;
    }

    new Notification(title, options);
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
