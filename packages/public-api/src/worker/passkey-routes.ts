import { ACCOUNT_PASSKEY_WEB_ORIGINS, type User } from '@aglit-ai/types';
import type { Context, Next } from 'hono';
import { accountPasskeyId, accountPasskeyPolicy, passkeyRequest } from '../services/passkey-service';
import type { AuthorizationService, AuthSession } from '../services/authorization-service';
import { provisionLoginTeam } from './team-access-catalog';
import { isStoreReviewer } from './review-login-accounts';
import { passkeyPage } from './passkey-page';
const ticketPattern = /^([a-f0-9]{64})\.([a-f0-9-]{36})\.([a-f0-9-]{36})$/;
const PREFIX = '/api/users/auth/passkeys/';
const loginPaths = new Set(['/create-with-oauth', '/auth/email/verify-code', '/refresh-token']);
const noStore = (c: Context) => c.header('Cache-Control', 'private, no-store');
const parse = async (c: Context, keys: string[]) => {
  if (Number(c.req.header('Content-Length') || 0) > 32_768) return null;
  const text = await c.req.text();
  if (text.length > 32_768) return null;
  try {
    const body = JSON.parse(text);
    return body && !Array.isArray(body) && Object.keys(body).length === keys.length &&
      Object.keys(body).every(k => keys.includes(k)) ? body : null;
  } catch { return null; }
};
const auth = (c: Context) => c.get('authService') as AuthorizationService;
function safeOrigin(c: Context): string {
  const url = new URL(c.req.url);
  // The page is served by the same public API origin in each environment.
  if (url.protocol !== 'https:' && !['localhost', '127.0.0.1', 'app.localhost'].includes(url.hostname))
    throw new Error('Passkeys require HTTPS');
  if (c.env.ENVIRONMENT === 'production' && url.origin !== 'https://console.aglit.ai')
    throw new Error('Use console.aglit.ai to manage passkeys');
  return url.origin;
}
async function issue(c: Context, session: AuthSession, payload: Record<string, unknown>, mode: 'login' | 'enroll') {
  const accountId = accountPasskeyId(session.email);
  const origin = safeOrigin(c);
  const result = await passkeyRequest(c.env, accountId, '/issue', { mode, origin, email: session.email,
    sessionId: session.sessionId, sessionToken: auth(c).toSessionCookieValue(session), version: session.passkeyVersion,
    generation: session.sessionGeneration, payload });
  if (!result.ok) return new Response(result.body, { status: result.status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
  const { nonce, browserSecret, pollSecret } = await result.json() as Record<string, string>;
  return c.json({ code: 'passkey_required', message: 'Verify your passkey to continue.',
    verificationUrl: `${origin}${PREFIX}page?mode=${mode}#${accountId}.${nonce}.${browserSecret}`,
    ticket: `${accountId}.${nonce}.${pollSecret}`, expiresIn: mode === 'enroll' ? 600 : 300 }, 428);
}
/** Gate every session-producing login response without duplicating provider exchanges. */
export async function gatePasskeyLogin(c: Context, next: Next) {
  await next();
  const path = c.req.path.replace(/^\/api\/users/, '');
  if (c.req.method !== 'POST' || !loginPaths.has(path) || !c.res.ok) return;
  const payload = await c.res.clone().json().catch(() => null) as Record<string, unknown> | null;
  if (!payload || typeof payload.sessionId !== 'string') return;
  const session = await auth(c).validateSession(payload.sessionId, { allowUnverifiedPasskey: true, throwOnUnavailable: true });
  if (!session) throw new Error('Login did not produce a valid session');
  if (path === '/refresh-token') {
    const priorToken = auth(c).extractSessionFromCookie(c.req.header('Cookie') ?? null) || c.req.header('X-Aglit-Public-Chat-Session');
    const prior = priorToken ? await auth(c).validateSession(priorToken, { throwOnUnavailable: true }) : null;
    if (prior?.email.toLowerCase() === session.email.toLowerCase()) {
      const policy = await accountPasskeyPolicy(c.env, prior.email, prior);
      session.passkeyVersion = policy.enabled ? policy.version : undefined;
      session.passkeyVerifiedAt = policy.enabled ? prior.passkeyVerifiedAt ?? prior.createdAt : undefined;
      payload.sessionId = auth(c).toSessionCookieValue(session);
      const headers = new Headers(c.res.headers);
      headers.delete('Set-Cookie');
      const secure = new URL(c.req.url).protocol === 'https:';
      headers.append('Set-Cookie', `${auth(c).getSessionCookieName()}=${payload.sessionId}; ${auth(c).getSecureCookieOptions({ secure, sameSite: 'Lax' })}`);
      headers.append('Set-Cookie', `${auth(c).getCsrfCookieName()}=${encodeURIComponent(session.csrfToken)}; ${auth(c).getCsrfCookieOptions({ secure, sameSite: 'Lax' })}`);
      c.res = new Response(JSON.stringify(payload), { status: c.res.status, headers });
    }
  }
  if (!(await accountPasskeyPolicy(c.env, session.email, session)).allowed) {
    const response = await issue(c, session, payload, 'login');
    // Do not release cookies, provider tokens, user metadata or an unverified session.
    c.res = new Response(response.body, { status: response.status, headers: response.headers });
    c.res.headers.delete('Set-Cookie');
  } else if (path !== '/refresh-token') {
    await provisionLoginTeam(c.env, session);
  }
}
export async function handlePasskeyPublic(c: Context) {
  noStore(c);
  const action = c.req.path.split('/').pop();
  if (action === 'page' && c.req.method === 'GET') {
    const nonce = crypto.randomUUID();
    c.header('Content-Security-Policy', `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`);
    c.header('Referrer-Policy', 'no-referrer');
    return c.html(passkeyPage(nonce));
  }
  if (c.req.method !== 'POST' || !['options', 'verify', 'complete'].includes(action || '')) return c.json({ error: 'Not found' }, 404);
  // Production shares one RP across the three first-party apps, never tenant sites.
  const apiOrigin = safeOrigin(c);
  const callerOrigin = c.req.header('Origin');
  const allowedOrigin = c.env.ENVIRONMENT === 'production'
    ? ACCOUNT_PASSKEY_WEB_ORIGINS.some(origin => origin === callerOrigin)
    : callerOrigin === apiOrigin;
  if (action !== 'complete' && !allowedOrigin) return c.json({ error: 'Trusted-origin passkey verification required' }, 403);
  const body = await parse(c, action === 'verify' ? ['ticket', 'credential'] : ['ticket']);
  const match = typeof body?.ticket === 'string' ? ticketPattern.exec(body.ticket) : null;
  if (!match) return c.json({ error: 'Invalid passkey request' }, 400);
  const [, accountId, nonce, secret] = match;
  const result = await passkeyRequest(c.env, accountId, `/${action}`, { nonce, secret, credential: body.credential });
  if (action !== 'complete' || !result.ok || result.status === 202) return new Response(result.body, { status: result.status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
  const { payload, version, mode } = await result.json() as { payload: Record<string, unknown>; version: string; mode: string };
  if (mode === 'login') {
    const session = await auth(c).validateSession(payload.sessionId as string, { allowUnverifiedPasskey: true, throwOnUnavailable: true });
    if (!session || accountPasskeyId(session.email) !== accountId) return c.json({ error: 'Session expired. Sign in again.' }, 401);
    await provisionLoginTeam(c.env, session);
    session.passkeyVersion = version;
    session.passkeyVerifiedAt = new Date().toISOString();
    payload.sessionId = auth(c).toSessionCookieValue(session);
    const secure = new URL(c.req.url).protocol === 'https:';
    c.header('Set-Cookie', `${auth(c).getSessionCookieName()}=${payload.sessionId}; ${auth(c).getSecureCookieOptions({ secure, sameSite: 'Lax' })}`);
    c.header('Set-Cookie', `${auth(c).getCsrfCookieName()}=${encodeURIComponent(session.csrfToken)}; ${auth(c).getCsrfCookieOptions({ secure, sameSite: 'Lax' })}`, { append: true });
  }
  return c.json(payload);
}
export async function handlePasskeyAccount(c: Context) {
  noStore(c);
  const context = c.get('authContext');
  const sessionToken = c.get('sessionId');
  if (!sessionToken || context?.isImpersonating || context?.source !== 'session')
    return c.json({ error: 'Sign in to your own account to manage passkeys.' }, 403);
  const session = await auth(c).validateSession(sessionToken, { throwOnUnavailable: true });
  if (!session) return c.json({ error: 'Sign in again.' }, 401);
  if (c.req.method === 'GET') {
    const { enabled, count } = await accountPasskeyPolicy(c.env, session.email, session);
    return c.json({ enabled, count });
  }
  if (isStoreReviewer(c.env, session.email))
    return c.json({ error: 'Review access is restricted' }, 403);
  if (session.principal !== 'human')
    return c.json({ error: 'Sign in on your own device to change account passkeys.' }, 403);
  if (!await parse(c, [])) return c.json({ error: 'Invalid request' }, 400);
  if (Date.now() - Date.parse(session.passkeyVerifiedAt ?? session.createdAt) > 10 * 60_000)
    return c.json({ error: 'Sign in again before changing passkey security.' }, 403);
  if (c.req.path.endsWith('/enroll')) return issue(c, session, { enabled: true }, 'enroll');
  const result = await passkeyRequest(c.env, accountPasskeyId(session.email), '/disable', {
    version: session.passkeyVersion, sessionId: session.sessionId, generation: session.sessionGeneration,
  });
  return new Response(result.body, { status: result.status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
}

/** "Confirm it's you": a computer-shared or legacy session cannot manage teams, because
 * agents on that computer share it. A passkey proves the person; this browser then gets
 * its own human session. Accounts without a passkey sign in with their provider instead. */
export async function confirmHumanSession(c: Context) {
  noStore(c);
  const context = c.get('authContext');
  const sessionToken = c.get('sessionId');
  if (!sessionToken || context?.isImpersonating || context?.source !== 'session')
    return c.json({ error: 'Sign in to your own account first.' }, 403);
  if (!await parse(c, [])) return c.json({ error: 'Invalid request' }, 400);
  const session = await auth(c).validateSession(sessionToken, { throwOnUnavailable: true });
  if (!session) return c.json({ error: 'Sign in again.' }, 401);
  if (session.principal === 'human') return c.json({ confirmed: true });
  const policy = await accountPasskeyPolicy(c.env, session.email, session);
  // Without a passkey the new session would be usable at once, so only a provider sign-in may follow.
  if (!policy.enabled) return c.json({ error: 'Sign in with Google to confirm it’s you.', code: 'passkey_unavailable' }, 409);
  const userService = c.get('userService') as { getUserByEmail(email: string): Promise<User | null> };
  const user = await userService.getUserByEmail(session.email);
  if (!user || user.id !== session.userId) return c.json({ error: 'Sign in again.' }, 401);
  // Unusable until the passkey verifies: it carries no passkey version yet.
  const human = await auth(c).createSession(user, { principal: 'human' });
  return issue(c, human, { sessionId: auth(c).toSessionCookieValue(human), csrfToken: human.csrfToken }, 'login');
}
