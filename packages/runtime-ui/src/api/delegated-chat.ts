import { getRemoteUserEmail } from '../config/api-auth-storage';
import { getRemoteDeviceId } from '../config/api';

// Presentation only. The Worker authorizes every request and the desktop
// atomically claims the opening message. No account roles are persisted here.
const openings = new Set<string>();

function openingKey(deviceId: string | null | undefined, sessionId: unknown) {
  const account = getRemoteUserEmail()?.trim().toLowerCase();
  const device = deviceId?.trim() || getRemoteDeviceId();
  return account && device && typeof sessionId === 'string' && sessionId
    ? JSON.stringify([account, device, sessionId]) : null;
}

export function rememberDelegatedChat(headers: Headers, deviceId: string | null, sessionId: unknown) {
  if (headers.get('x-aglit-chat-role') !== 'delegator') return;
  const key = openingKey(deviceId, sessionId);
  if (!key) return;
  openings.add(key);
  if (openings.size > 128) openings.delete(openings.values().next().value!);
}

export function isDelegatedChat(deviceId: string | null | undefined, sessionId: string | undefined) {
  const key = openingKey(deviceId, sessionId);
  return !!key && openings.has(key);
}
