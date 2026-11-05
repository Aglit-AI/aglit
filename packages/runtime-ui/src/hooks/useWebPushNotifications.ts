import { getPublicAppOrigin } from '../config/service-endpoints';
import { useEffect } from 'react';
import { createPublicApiClient } from '@aglit-ai/public-api-client';
import { getRemotePublicApiAuthHeaders } from '../config/api';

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

export function useWebPushNotifications(enabled = true): void {
  useEffect(() => {
    if (!enabled || typeof window === 'undefined') return;
    if (
      !('serviceWorker' in navigator) ||
      !('PushManager' in window) ||
      !('Notification' in window)
    ) {
      return;
    }
    if (window.location.protocol !== 'https:' && window.location.hostname !== 'localhost') {
      return;
    }

    let cancelled = false;
    const setup = async () => {
      const config = (await publicApiClient.invoke(
        '/users/me/push/webpush-config',
        {}
      )) as WebPushConfigResponse;
      if (cancelled || !config?.supported || !config.publicKey) {
        return;
      }

      let permission = Notification.permission;
      if (permission === 'default') {
        permission = await Notification.requestPermission();
      }
      if (cancelled || permission !== 'granted') {
        return;
      }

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
      if (!cancelled) {
        await registerSubscription(subscription);
      }
    };

    void setup().catch(error => {
      console.warn('[WebPush] Failed to register browser notifications', error);
    });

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
