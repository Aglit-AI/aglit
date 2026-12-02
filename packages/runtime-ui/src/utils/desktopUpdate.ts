import { getPublicChatAuthGeneration, PUBLIC_CHAT_AUTH_CHANGED_EVENT } from '../config/api-auth-storage';

export const DESKTOP_UPDATING = 'desktop_updating';
export const DESKTOP_UPDATE_NOTICE = 'Computer updating… reconnecting automatically.';
const UPDATE_EVENT = 'aglit:desktop-update-status';
const MAX_UPDATE_WAIT_MS = 120_000;
const statusHeader = 'x-aglit-device-status';
const updateBody = { authenticated: false, reason: DESKTOP_UPDATING, error: DESKTOP_UPDATING };

type DesktopUpdate = {
  authGeneration: number;
  retryAt: number;
  expiresAt: number;
};

const updates = new Map<string, DesktopUpdate>();
const verifiedControlResponses = new WeakMap<Response, number>();

export function desktopUpdateDelay(response: Response): number | null {
  return verifiedControlResponses.get(response) ?? null;
}

/** Called by the device transport only for the trusted, explicitly scoped relay. */
export function readRelayDesktopUpdateDelay(response: Response): number | null {
  if (response.status !== 503 || response.headers.get(statusHeader) !== DESKTOP_UPDATING) return null;
  const seconds = response.headers.get('retry-after');
  if (!seconds || !/^[1-9][0-9]?$/.test(seconds) || Number(seconds) > 60) return null;
  return Number(seconds) * 1000;
}

export function desktopUpdateResponse(retryMs: number, method = 'GET'): Response {
  const seconds = Math.max(1, Math.min(60, Math.ceil(retryMs / 1000)));
  const response = new Response(method === 'HEAD' ? null : JSON.stringify(updateBody), {
    status: 503,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      'Retry-After': String(seconds),
      [statusHeader]: DESKTOP_UPDATING,
    },
  });
  verifiedControlResponses.set(response, seconds * 1000);
  return response;
}

export function desktopUpdateError(retryAfterMs: number) {
  return Object.assign(new Error(DESKTOP_UPDATE_NOTICE), {
    status: 503, code: DESKTOP_UPDATING, body: updateBody, retryAfterMs,
  });
}

export function readDesktopUpdate(deviceId: string | null | undefined): DesktopUpdate | null {
  const update = deviceId ? updates.get(deviceId) : undefined;
  return update && update.authGeneration === getPublicChatAuthGeneration() ? update : null;
}

export function subscribeDesktopUpdates(listener: () => void): () => void {
  window.addEventListener(UPDATE_EVENT, listener);
  window.addEventListener(PUBLIC_CHAT_AUTH_CHANGED_EVENT, listener);
  return () => {
    window.removeEventListener(UPDATE_EVENT, listener);
    window.removeEventListener(PUBLIC_CHAT_AUTH_CHANGED_EVENT, listener);
  };
}

export function noteDesktopUpdate(deviceId: string, delayMs: number, authGeneration: number): void {
  if (authGeneration !== getPublicChatAuthGeneration()) return;
  const now = Date.now();
  const previous = readDesktopUpdate(deviceId);
  // Concurrent failures share the first retry window instead of sliding it forward.
  if (previous && (previous.retryAt > now || previous.expiresAt <= now)) return;
  const expiresAt = previous?.expiresAt ?? now + MAX_UPDATE_WAIT_MS;
  updates.set(deviceId, { authGeneration, retryAt: Math.min(now + delayMs, expiresAt), expiresAt });
  if (updates.size > 256) updates.delete(updates.keys().next().value!);
  window.dispatchEvent(new Event(UPDATE_EVENT));
}

export function finishDesktopUpdate(deviceId: string | null | undefined, expected: DesktopUpdate | null): void {
  if (!deviceId || !expected || readDesktopUpdate(deviceId)?.expiresAt !== expected.expiresAt) return;
  updates.delete(deviceId);
  window.dispatchEvent(new Event(UPDATE_EVENT));
}
