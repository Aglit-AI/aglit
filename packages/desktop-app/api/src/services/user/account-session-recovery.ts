import { getDefaultPublicApiBaseUrl } from '../../config/remote-config';
import type { FileStorageManager } from '../core/file-storage-manager';
import { OAuthStorageHelper, type UnifiedOAuthStorage, type UserOAuthSession } from '../core/oauth-storage-schema';
import { applicationSessionCredential } from './account-server-service';
import { readAccountServerSelection } from './account-server-state';

const CHECK_MS = 5 * 60_000;
const running = new Set<string>();

/**
 * Builds before a9edcbdaa2 deactivated the whole local session when only the
 * Google refresh token died (Google retires old ones). The Aglit account
 * session itself stays valid on the server, but the computer stayed signed out
 * — no Anywhere Access, rosters or model accounts — until a person signed in.
 *
 * While no session is active, take the most recent deactivated one and ask the
 * account server whether it still accepts it. Only a 200 from /users/me
 * reactivates it. Explicit sign-out removes the session, so it is never
 * revived; an account switch leaves another session active, so this never
 * runs; a session the server ended answers 401 and stays inactive.
 */
export function startAccountSessionRecovery(storage: FileStorageManager): void {
  if (running.has(storage.userDataPath)) return;
  running.add(storage.userDataPath);
  const tick = async () => {
    try { await recoverDeactivatedAccountSession(storage); } catch (error) {
      console.warn('[AccountRecovery] Check failed:', error instanceof Error ? error.message : 'unavailable');
    } finally { setTimeout(() => { void tick(); }, CHECK_MS).unref?.(); }
  };
  setTimeout(() => { void tick(); }, 15_000).unref?.();
}

function recoverable(session: UserOAuthSession): { origin: string; sessionId: string; csrfToken: string; expiresAt: string } | null {
  const account = session.publicApiSession;
  const sessionId = account?.sessionId?.trim(), csrfToken = account?.csrfToken?.trim();
  if (!sessionId || !csrfToken || !session.user.email) return null;
  const expiresAt = session.session.expiresAt;
  if (!(Date.parse(expiresAt) > Date.now())) return null;
  const selected = readAccountServerSelection().origin;
  const origin = new URL(selected ?? getDefaultPublicApiBaseUrl()).origin;
  if ((selected && account?.origin !== selected) || (account?.origin && account.origin !== origin)) return null;
  return { origin, sessionId, csrfToken, expiresAt };
}

export async function recoverDeactivatedAccountSession(storage: FileStorageManager): Promise<boolean> {
  const data = await storage.get<UnifiedOAuthStorage>(OAuthStorageHelper.STORAGE_KEY, 'sessions');
  const sessions = Object.values(data?.userSessions ?? {});
  if (!data || !sessions.length || sessions.some(session => session.session.isActive)) return false;
  const candidate = sessions
    .filter(session => recoverable(session))
    .sort((a, b) => Date.parse(b.session.lastActivity) - Date.parse(a.session.lastActivity))[0];
  const credentials = candidate && recoverable(candidate);
  if (!candidate || !credentials) return false;
  const { createBearerAuthHeaders, createDesktopPublicApiClient } = await import('../../utils/public-api-client');
  const response = await createDesktopPublicApiClient().request('/users/me', {}, {
    headers: createBearerAuthHeaders(applicationSessionCredential(credentials.origin, credentials)),
    signal: AbortSignal.timeout(10_000),
  });
  const body = response.ok ? await response.json().catch(() => null) as { email?: unknown; user?: { email?: unknown } } | null : null;
  if (!response.ok) await response.body?.cancel().catch(() => undefined);
  const email = String(body?.email ?? body?.user?.email ?? '').trim().toLowerCase();
  if (!response.ok || email !== candidate.user.email.trim().toLowerCase()) return false;
  // Re-read: a sign-in or sign-out may have happened during the request.
  const current = await storage.get<UnifiedOAuthStorage>(OAuthStorageHelper.STORAGE_KEY, 'sessions');
  const latest = current?.userSessions[candidate.sessionId];
  if (!current || !latest || Object.values(current.userSessions).some(session => session.session.isActive)) return false;
  const now = new Date().toISOString();
  await storage.put(OAuthStorageHelper.STORAGE_KEY, 'sessions', OAuthStorageHelper.addSession(current, {
    ...latest, session: { ...latest.session, isActive: true, lastActivity: now },
  }));
  console.warn('[AccountRecovery] Reactivated the Aglit account session the server still accepts', { provider: latest.user.provider });
  return true;
}
