import type {UserOAuthSession} from '../core/oauth-storage-schema';

/** Server codes that mean the Aglit account session itself is gone. */
const ACCOUNT_SESSION_ENDED = new Set(['account_session_required', 'passkey_required']);

/**
 * Local session state after a permanent /users/refresh-token failure.
 *
 * The account server answers a dead provider token (for example Google
 * invalid_grant after Google retires an old refresh token) with a plain 401,
 * and a dead Aglit account session with `account_session_required`. The Aglit
 * account session is persistent and independent of provider tokens, so a
 * provider failure only retires the provider refresh token. Deactivating the
 * whole session there silently signed computers out of Anywhere Access, team
 * rosters and model accounts while their account session was still valid.
 */
export function sessionAfterPermanentRefreshFailure(session: UserOAuthSession, responseBody: string): UserOAuthSession {
  let code: unknown;
  try { code = (JSON.parse(responseBody) as {code?: unknown} | null)?.code; } catch { code = undefined; }
  const accountSessionEnded = (typeof code === 'string' && ACCOUNT_SESSION_ENDED.has(code)) ||
    !session.publicApiSession?.sessionId?.trim();
  const lastActivity = new Date().toISOString();
  if (!accountSessionEnded) {
    console.warn('[UserOAuth] Provider refresh token retired; Aglit account session kept', {provider: session.user.provider});
    return {...session, tokens: {...session.tokens, refreshToken: undefined}, session: {...session.session, lastActivity}};
  }
  return {...session, tokens: {...session.tokens, refreshToken: undefined}, session: {...session.session, isActive: false, lastActivity}};
}
