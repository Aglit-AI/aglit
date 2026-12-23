import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import type { KVNamespace } from '@cloudflare/workers-types';
import { createAuthorizationService } from '../services/authorization-service';

type Environment = Parameters<typeof createAuthorizationService>[0] & {
  USER_REGISTRY: KVNamespace;
  AGLIT_GAME_DEV_HOST?: string;
  ENVIRONMENT: string;
  AGLIT_TAILSCALE_DOMAIN?: string;
};

import { allowAttempt, consumeGrant, issueGrant } from './game-grants';

// Deployment setting only. The browser never selects a host, port or return path.
function gameOrigin(env: Environment) {
  const domain = env.AGLIT_TAILSCALE_DOMAIN;
  const host = env.AGLIT_GAME_DEV_HOST || 'agle';
  if (!domain || !/^[a-z0-9-]+[.]ts[.]net$/.test(domain) ||
      !/^[a-z0-9][a-z0-9-]{0,62}$/.test(host)) return null;
  return 'https://' + host + '.' + domain + ':8448';
}
const token = /^[A-Za-z0-9_-]{43}$/;
const digest = (s: string) => createHash('sha256').update(s).digest('hex');
const headers = {
  'Cache-Control': 'private, no-store',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
  'X-Content-Type-Options': 'nosniff',
};
const redirect = (url: URL) => new Response(null, {
  status: 303, headers: { ...headers, Location: url.href },
});

export async function gameSignIn(request: Request, env: Environment) {
  const id = randomUUID();
  const url = new URL(request.url);
  const config = env.ENVIRONMENT === 'development' && url.origin === 'https://dev.aglit.ai';
  const log = (reason: string) => console.warn('[game sign-in]', { id, target: config ? 'world' : 'none', reason });
  const reject = (reason: string, status = 400, error = 'invalid_request') => {
    log(reason);
    return Response.json({ error }, { status, headers });
  };
  const unavailable = () => reject('unavailable', 503, 'temporarily_unavailable');
  const limited = () => reject('rate', 429, 'rate_limited');
  const denied = () => reject('account', 403, 'access_denied');
  if (!config) return reject('deployment');
  try {
    const secret = env.SESSION_HMAC_SECRET;
    const world = gameOrigin(env);
    if (!world || !secret || secret.length < 32) return unavailable();
    const binding = 'world:' + world;
    if (!allowAttempt(digest(request.headers.get('CF-Connecting-IP') || 'shared'))) return limited();
    const auth = createAuthorizationService(env);
    const active = async (userId: string, email?: string) => {
      const user = await env.USER_REGISTRY.get<{
        id: string; email: string; disabled?: boolean; disabledAt?: string;
        deletedAt?: string; active?: boolean; isActive?: boolean; status?: string;
      }>('user:' + userId, 'json');
      if (!user || user.id !== userId || user.disabled || user.disabledAt ||
          user.deletedAt || user.active === false || user.isActive === false ||
          (user.status && user.status !== 'active') ||
          (email && user.email.toLowerCase() !== email.toLowerCase())) return false;
      return true;
    };

    if (url.pathname === '/auth/game/exchange') {
      if (request.method !== 'POST' || url.search || request.headers.has('Origin') ||
          request.headers.has('Cookie') || request.headers.has('Authorization') ||
          request.headers.get('Content-Type') !== 'application/json' ||
          !/^[1-9]\d{0,2}$/.test(request.headers.get('Content-Length') || ''))
        return reject('exchange_headers');
      const body = await request.json().catch(() => null) as Record<string, unknown> | null;
      if (!body || Object.keys(body).length !== 3 || body.target !== 'world' ||
          typeof body.code !== 'string' || !token.test(body.code) ||
          typeof body.verifier !== 'string' || !token.test(body.verifier)) return reject('exchange_input');
      const result = consumeGrant(digest(body.code), binding, digest(body.verifier));
      if (!result.grant) return reject(result.reason, 400, 'invalid_grant');
      const grant = result.grant;
      const options = { throwOnUnavailable: true };
      if (await auth.sessionIsRevoked(grant.sessionId, options) ||
          (grant.parent && await auth.sessionIsRevoked(grant.parent, options)) ||
          !await active(grant.userId)) return denied();
      const alias = createHmac('sha256', secret).update('game:v1:world\0' + grant.userId).digest('hex');
      return Response.json({ playerId: 'p_' + alias, displayName: 'Player ' + alias.slice(0, 6).toUpperCase() }, { headers });
    }
    const q = url.searchParams;
    const state = q.get('state') || '';
    const challenge = q.get('challenge') || '';
    if (request.method !== 'GET' || !['/auth/game/start', '/auth/game/resume', '/auth/game/cancel'].includes(url.pathname) ||
        [...q].length !== 3 || q.get('target') !== 'world' || !token.test(state) ||
        !/^[a-f0-9]{64}$/.test(challenge)) return reject('start_input');
    const callback = new URL('/auth/callback', world);
    callback.searchParams.set('state', state);
    const cancel = () => {
      log('cancelled');
      callback.searchParams.set('error', 'access_denied');
      return redirect(callback);
    };
    if (url.pathname === '/auth/game/cancel') return cancel();
    const cookies = request.headers.get('Cookie') || '';
    if (cookies.split(';').filter(c => c.trim().startsWith('aglit_session_id=')).length > 1)
      return reject('duplicate_session');
    const cookie = auth.extractSessionFromCookie(cookies);
    const session = cookie ? await auth.validateSession(cookie, { throwOnUnavailable: true }) : null;
    if (session && ((session.principal && session.principal !== 'human') ||
        !await active(session.userId, session.email))) return denied();
    if (!session) {
      if (url.pathname === '/auth/game/resume') return cancel();
      const resume = new URL('/auth/game/resume', url.origin);
      resume.search = new URLSearchParams({ target: 'world', challenge, state }).toString();
      const login = new URL('/', url.origin);
      login.search = new URLSearchParams({ login: '1', redirectTo: resume.href }).toString();
      const cancelPath = '/auth/game/cancel' + resume.search;
      return new Response('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">' +
        '<title>Aglit World</title><main><h1>Sign in to Aglit World</h1>' +
        '<p>World receives a player ID and nickname. Your email stays with Aglit.</p>' +
        '<p><a href="' + login.href.replaceAll('&', '&amp;') + '">Sign in or create an Aglit account</a></p>' +
        '<a href="' + cancelPath.replaceAll('&', '&amp;') + '">Cancel</a></main>',
        { headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8' } });
    }
    const code = randomBytes(32).toString('base64url');
    if (!issueGrant(digest(code), { binding, challenge, userId: session.userId,
      sessionId: session.sessionId, parent: session.handoffFrom,
      expires: Math.min(Date.now() + 60000, Date.parse(session.expiresAt)) })) return limited();
    callback.searchParams.set('code', code);
    return redirect(callback);
  } catch {
    return unavailable();
  }
}
