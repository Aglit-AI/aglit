import { getPublicAppOrigin } from '../config/service-endpoints';
import { useEffect } from 'react';
import { createPublicApiClient } from '@aglit-ai/public-api-client';
import { getRemotePublicApiAuthHeaders } from '../config/api';
import { isElectronDesktopContext } from '../config/electron-desktop-context';

const SERVICE_WORKER_PATH = '/aglit-web-push-sw.js';
const WEB_PUSH_DEVICE_ID_KEY = 'aglit_web_push_device_id';

type WebPushConfigResponse = {
  success?: boolean;
  supported?: boolean;
  publicKey?: string | null;
};

const readCookie = (name: string): string | null => {
  if (typeof document === 'undefined') return null;
  const match = document.cookie.match(
    new RegExp(`(?:^|; )${name.replace(/[-[\]/{}()*+?.\\^$|]/g, '\\$&')}=([^;]*)`)
  );
  return match ? decodeURIComponent(match[1]) : null;
};

const getOrCreateDeviceFingerprint = (): string => {
  try {
    const existing = window.localStorage.getItem(WEB_PUSH_DEVICE_ID_KEY);
    if (existing) return existing;
    const next =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    window.localStorage.setItem(WEB_PUSH_DEVICE_ID_KEY, next);
    return next;
  } catch {
    return 'web-browser';
  }
};

const urlBase64ToArrayBuffer = (value: string): ArrayBuffer => {
  const padding = '='.repeat((4 - (value.length % 4)) % 4);
  const base64 = `${value}${padding}`.replace(/-/g, '+').replace(/_/g, '/');
  const raw = window.atob(base64);
  const bytes = Uint8Array.from([...raw].map(char => char.charCodeAt(0)));
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
};

const publicApiClient = createPublicApiClient({
  baseUrl: getPublicAppOrigin(),
  credentials: 'include',
  resolveHeaders: () => getRemotePublicApiAuthHeaders(),
});

const registerSubscription = async (subscription: PushSubscription): Promise<void> => {
  const serialized = subscription.toJSON();
  const endpoint = serialized.endpoint;
  const p256dh = serialized.keys?.p256dh;
  const auth = serialized.keys?.auth;
  if (!endpoint || !p256dh || !auth) {
    return;
  }

  const csrfToken = readCookie('aglit_csrf_token');
  const headers = new Headers({ 'Content-Type': 'application/json' });
  if (csrfToken) {
    headers.set('X-AGLIT-CSRF', csrfToken);
  }

  await publicApiClient.invoke(
    '/users/me/push/devices',
    {
      pushToken: endpoint,
      platform: 'web',
      service: 'webpush',
      deviceLabel: 'Web browser - Aglit',
      deviceFingerprint: getOrCreateDeviceFingerprint(),
      webPushKeys: { p256dh, auth },
      appVersion: 'web',
      osVersion: navigator.userAgent,
    },
    { headers }
  );
};

/** Browser push state for this page: 'unsupported' when it cannot be offered here. */
export const getWebPushPermission = (): NotificationPermission | 'unsupported' => {
  if (typeof window === 'undefined' || isElectronDesktopContext()) return 'unsupported';
  if (
    !('serviceWorker' in navigator) ||
    !('PushManager' in window) ||
    !('Notification' in window)
  ) {
    return 'unsupported';
  }
  if (window.location.protocol !== 'https:' && window.location.hostname !== 'localhost') {
    return 'unsupported';
  }
  return Notification.permission;
};

/**
 * Subscribes this browser once permission is granted. Never prompts.
 * Returns false when the server does not offer web push.
 */
const subscribeWebPush = async (isCancelled: () => boolean = () => false): Promise<boolean> => {
  const config = (await publicApiClient.invoke(
    '/users/me/push/webpush-config',
    {}
  )) as WebPushConfigResponse;
  if (!config?.supported || !config.publicKey) return false;
  if (isCancelled()) return true;
  const registration = await navigator.serviceWorker.register(SERVICE_WORKER_PATH, {
    scope: '/',
  });
  const existing = await registration.pushManager.getSubscription();
  const subscription =
    existing ??
    (await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToArrayBuffer(config.publicKey),
    }));
  if (!isCancelled()) {
    await registerSubscription(subscription);
  }
  return true;
};

/**
 * Asks for browser notification permission and subscribes. Call only from a
 * click: browsers ignore or demote permission requests made without one.
 */
export const enableWebPushNotifications = async (): Promise<NotificationPermission> => {
  if (getWebPushPermission() === 'unsupported') {
    throw new Error('This browser does not support notifications.');
  }
  const permission = await Notification.requestPermission();
  if (permission === 'granted' && !(await subscribeWebPush())) {
    throw new Error('Browser notifications are not available right now.');
  }
  return permission;
};

export function useWebPushNotifications(enabled = true): void {
  useEffect(() => {
    const permission = enabled ? getWebPushPermission() : 'unsupported';
    if (permission === 'unsupported') return;

    let cancelled = false;
    // Page load only refreshes a subscription the person already allowed.
    // Permission is requested from Notifications > Settings.
    if (permission === 'granted') {
      void subscribeWebPush(() => cancelled).catch(error => {
        console.warn('[WebPush] Failed to register browser notifications', error);
      });
    }

    const handleServiceWorkerMessage = (event: MessageEvent) => {
      const payload = event.data;
      if (!payload || payload.type !== 'aglit:task-notification') {
        return;
      }
      window.dispatchEvent(
        new CustomEvent('aglit:task-notification', {
          detail: payload.notification,
        })
      );
    };
    navigator.serviceWorker.addEventListener('message', handleServiceWorkerMessage);

    return () => {
      cancelled = true;
      navigator.serviceWorker.removeEventListener('message', handleServiceWorkerMessage);
    };
  }, [enabled]);
}
