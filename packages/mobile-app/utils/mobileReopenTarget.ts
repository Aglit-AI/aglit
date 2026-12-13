import type { ActiveChatTarget } from '../types/mobileApp';

const MAX_REOPEN_AGE_MS = 7 * 24 * 60 * 60 * 1_000;
const normalize = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

// Navigation hints only: the shared route still requires fresh authorization.
export function serializeMobileReopenTarget(
  target: ActiveChatTarget,
  email: string | null,
  now = Date.now()
): string | null {
  const account = normalize(email).toLowerCase();
  const deviceId = normalize(target.deviceId);
  const sessionId = normalize(target.sessionId);
  if (!account || !deviceId || sessionId.startsWith('stream-only-')) return null;
  return JSON.stringify({
    account,
    deviceId,
    sessionId: sessionId || null,
    employeeId: normalize(target.employeeId),
    savedAt: now,
  });
}

export function readMobileReopenTarget(
  value: string | null,
  email: string | null,
  now = Date.now()
): (ActiveChatTarget & { deviceId: string }) | null {
  if (!value || !normalize(email)) return null;
  try {
    const saved = JSON.parse(value);
    if (
      saved.account !== normalize(email).toLowerCase() ||
      typeof saved.savedAt !== 'number' ||
      now < saved.savedAt ||
      now - saved.savedAt > MAX_REOPEN_AGE_MS
    )
      return null;
    const deviceId = normalize(saved.deviceId);
    const sessionId = normalize(saved.sessionId);
    if (!deviceId || (saved.sessionId != null && typeof saved.sessionId !== 'string') ||
        sessionId.startsWith('stream-only-')) return null;
    return {
      deviceId,
      ...(sessionId ? { sessionId } : {}),
      employeeId: normalize(saved.employeeId),
      title: 'Chat',
      surface: 'chat',
    };
  } catch {
    return null;
  }
}

// A local computer is a navigation hint, never a remote device/session.
export type PhoneReopenTarget = { account: string; phoneComputerId: string };
export function serializePhoneReopenTarget(account: string, phoneComputerId: string) {
  return JSON.stringify({ account: normalize(account).toLowerCase(), phoneComputerId, savedAt: Date.now() });
}

export async function resolveMobileLaunchTarget(options: {
  initialUrl: string | null;
  parseUrl: (url: string) => (ActiveChatTarget & { deviceId: string }) | null;
  canRestore: boolean;
  email: string | null;
  readSaved: () => Promise<string | null>;
}): Promise<(ActiveChatTarget & { deviceId: string }) | PhoneReopenTarget | null> {
  const explicit = options.initialUrl ? options.parseUrl(options.initialUrl) : null;
  if (explicit) return explicit;
  if (!options.canRestore) return null;
  const value = await options.readSaved();
  const remote = readMobileReopenTarget(value, options.email);
  if (!value || remote) return remote;
  try {
    const saved = JSON.parse(value);
    const account = normalize(options.email).toLowerCase();
    const age = Date.now() - saved.savedAt;
    if (account && saved.account === account && typeof saved.savedAt === 'number' &&
        age >= 0 && age <= MAX_REOPEN_AGE_MS && typeof saved.phoneComputerId === 'string' &&
        /^(legacy|[a-f0-9-]{36})$/.test(saved.phoneComputerId))
      return { account, phoneComputerId: saved.phoneComputerId };
  } catch { /* Ignore damaged navigation hints. */ }
  return null;
}
