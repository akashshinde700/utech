// Desktop notification helpers — progressive enhancement only.
// Notifications are opt-in from the bell's menu, never requested on load.
// The backend remains the source of truth: this module only shows a native
// notification for records the user has just loaded; it never invents data.

export const NOTIFICATIONS_PREFERENCE_KEY = 'utech.desktopNotifications';

export function getNotificationsPreference() {
  try {
    return localStorage.getItem(NOTIFICATIONS_PREFERENCE_KEY) === 'on';
  } catch {
    return false;
  }
}

export function setNotificationsPreference(on) {
  try {
    localStorage.setItem(NOTIFICATIONS_PREFERENCE_KEY, on ? 'on' : 'off');
  } catch {
    /* private browsing — preference simply won't persist */
  }
}

export function notificationsSupported() {
  return typeof window !== 'undefined' && typeof window.Notification?.requestPermission === 'function';
}

export async function requestNotificationsPermission() {
  if (!notificationsSupported()) return 'unsupported';
  try {
    return await Notification.requestPermission();
  } catch {
    return 'denied';
  }
}

// Show a notification only when permitted AND the user opted in. Returns
// false otherwise; failures are swallowed (a native toast is cosmetic).
export function notifyDesktop(title, body, tag) {
  if (!notificationsSupported() || Notification.permission !== 'granted' || !getNotificationsPreference()) return false;
  try {
    const notification = new Notification(title, {
      body,
      tag: tag || 'utech',
      icon: '/icons/icon-192.png',
      badge: '/icons/icon-192.png',
    });
    // Close desktop notifications automatically; they are informational and
    // the in-app bell keeps the durable unread record.
    setTimeout(() => notification.close(), 8000);
    return true;
  } catch {
    return false;
  }
}
