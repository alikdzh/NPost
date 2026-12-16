export type BrowserPushPermission = 'granted' | 'denied' | 'default' | 'unsupported';

export function getBrowserNotificationPermission(): BrowserPushPermission {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  return window.Notification.permission;
}

export async function requestBrowserNotificationPermission(): Promise<BrowserPushPermission> {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  if (window.Notification.permission === 'granted') {
    return 'granted';
  }
  if (window.Notification.permission === 'denied') {
    return 'denied';
  }
  try {
    const result = await window.Notification.requestPermission();
    return result;
  } catch {
    return window.Notification.permission;
  }
}

export async function showLocalPushNotification(params: {
  title: string;
  body: string;
  targetRoute?: string | null;
  tag?: string;
  onClickNavigate?: (route: string) => void;
}): Promise<boolean> {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return false;
  }
  if (window.Notification.permission !== 'granted') {
    return false;
  }

  const route = params.targetRoute || '/streak';
  const tag = params.tag || 'npost-streak-reminder';

  try {
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg) {
        await reg.showNotification(params.title, {
          body: params.body,
          tag,
          data: { targetRoute: route },
        });
        return true;
      }
    }
  } catch {
    // Fall back to standard Notification API
  }

  try {
    const notification = new window.Notification(params.title, {
      body: params.body,
      tag,
    });
    notification.onclick = () => {
      try {
        window.focus();
      } catch {
        // Ignore focus errors in restricted WebViews
      }
      if (params.onClickNavigate) {
        params.onClickNavigate(route);
      }
      notification.close();
    };
    return true;
  } catch {
    return false;
  }
}
