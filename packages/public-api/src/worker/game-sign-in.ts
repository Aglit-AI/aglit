import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import type { KVNamespace } from '@cloudflare/workers-types';
import { createAuthorizationService } from '../services/authorization-service';

type Environment = Parameters<typeof createAuthorizationService>[0] & {
  USER_REGISTRY: KVNamespace;
  AGLIT_GAME_DEV_HOST?: string;
  ENVIRONMENT: string;
  AGLIT_TAILSCALE_DOMAIN?: string;
  // Reviewed game address outside Dev, for example https://world.example.
  AGLIT_WORLD_ORIGIN?: string;
  // Worker secret used only for player ids. Never a var, never in the repo.
  GAME_PLAYER_ID_SECRET?: string;
};

import {
  allowAttempt, consumeGrant, failuresAllowed, issueGrant, markUsed, openGrant, sealGrant,
} from './game-grants';

// Deployment setting only. The browser never selects a host, port or return path.
function devGameOrigin(env: Environment) {
  const domain = env.AGLIT_TAILSCALE_DOMAIN;
  const host = env.AGLIT_GAME_DEV_HOST || 'agle';
  if (!domain || !/^[a-z0-9-]+[.]ts[.]net$/.test(domain) ||
      !/^[a-z0-9][a-z0-9-]{0,62}$/.test(host)) return null;
  return 'https://' + host + '.' + domain + ':8448';
}
function reviewedGameOrigin(value?: string) {
  if (!value) return null;
  try {
    const origin = new URL(value);
    // Exactly one https origin: no path, query, credentials or wildcard.
    if (origin.protocol !== 'https:' || (value !== origin.origin && value !== origin.origin + '/')) return null;
    return origin.origin;
  } catch {
    return null;
  }
}
const token = /^[A-Za-z0-9_-]{43}$/;
const sealed = /^[A-Za-z0-9_-]{60,1400}$/;
const startKeys = new Set(['target', 'state', 'challenge', 'v']);
const checkLifetime = 12 * 60 * 60 * 1000;
const digest = (s: string) => createHash('sha256').update(s).digest('hex');
type Sealed = { b: string; c?: string; u: string; s: string; p?: string; e: number; x: number };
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
  const dev = env.ENVIRONMENT === 'development';
  // Dev keeps its private tailnet game. Everywhere else, sign-in stays off
  // until the reviewed game address is set for that environment.
  const config = dev ? url.origin === 'https://dev.aglit.ai'
    : env.ENVIRONMENT === 'production' && url.origin === 'https://console.aglit.ai' &&
      !!env.AGLIT_WORLD_ORIGIN;
  const log = (reason: string) => console.warn('[game sign-in]', { id, target: config ? 'world' : 'none', reason });
  let failed = () => {};
  const reject = (reason: string, status = 400, error = 'invalid_request') => {
    log(reason);
    if (status === 400 || status === 403) failed();
    return Response.json({ error }, { status, headers });
  };
  const unavailable = () => reject('unavailable', 503, 'temporarily_unavailable');
  const limited = () => reject('rate', 429, 'rate_limited');
  const denied = () => reject('account', 403, 'access_denied');
  if (!config) return reject('deployment');
  try {
    const world = dev ? devGameOrigin(env) : reviewedGameOrigin(env.AGLIT_WORLD_ORIGIN);
    if (!world || (!dev && world !== 'https://world.aglit.ai')) {
      return unavailable();
    }
    // Dev still requires its explicit secret and keeps its v1 player identities.
    const devSecret = dev ? env.SESSION_HMAC_SECRET : undefined;
    if (dev && (!devSecret || devSecret.length < 32)) return unavailable();
    const playerKey = env.GAME_PLAYER_ID_SECRET || devSecret || '';
    if (playerKey.length < 32) return unavailable();
    const auth = createAuthorizationService(env);
    // Use the same session authority as the Console, including on installations
    // without a standalone session secret. Never use the player ID key to sign in.
    const sealKey = auth.worldGrantKey();
    if (!sealKey) return unavailable();
    const binding = 'world:' + world;
    const address = request.headers.get('CF-Connecting-IP') || (dev ? 'local' : '');
    if (!address) return reject('client');
    const visitor = digest(address);
    const redeeming = url.pathname === '/auth/game/exchange' || url.pathname === '/auth/game/check';
    if (redeeming) {
      if (!failuresAllowed('f:' + visitor)) return limited();
      failed = () => { allowAttempt('f:' + visitor); };
    } else if (!allowAttempt(visitor)) return limited();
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
    const live = async (grant: { sessionId: string; parent?: string; userId: string }) => {
      const options = { throwOnUnavailable: true };
      return !await auth.sessionIsRevoked(grant.sessionId, options) &&
        !(grant.parent && await auth.sessionIsRevoked(grant.parent, options)) &&
        await active(grant.userId);
    };
    const readJson = async () => {
      const length = request.headers.get('Content-Length') || '';
      if (request.method !== 'POST' || url.search || request.headers.has('Origin') ||
          request.headers.has('Cookie') || request.headers.has('Authorization') ||
          request.headers.get('Content-Type') !== 'application/json' ||
          !/^[1-9]\d{0,3}$/.test(length) || Number(length) > 2048) return null;
      return await request.json().catch(() => null) as Record<string, unknown> | null;
    };

    // The game server rechecks a longer game session here. 204 means the
    // Aglit session and account are still good; anything else ends it.
    if (url.pathname === '/auth/game/check') {
      const body = await readJson();
      if (!body || Object.keys(body).length !== 2 || body.target !== 'world' ||
          typeof body.check !== 'string' || !sealed.test(body.check)) return reject('check_input');
      const grant = openGrant<Sealed>(sealKey, 'check', body.check);
      if (!grant) return reject('unknown_or_replayed', 400, 'invalid_grant');
      if (grant.b !== binding) return reject('binding', 400, 'invalid_grant');
      if (!(grant.e > Date.now())) return reject('expired', 400, 'invalid_grant');
      if (!await live({ sessionId: grant.s, parent: grant.p, userId: grant.u })) return denied();
      return new Response(null, { status: 204, headers });
    }

    if (url.pathname === '/auth/game/exchange') {
      const body = await readJson();
      if (!body) return reject('exchange_headers');
      const keys = Object.keys(body);
      const wantsCheck = body.check === true;
      if (keys.length !== (wantsCheck ? 4 : 3) || keys.some(k => !['target', 'code', 'verifier', 'check'].includes(k)) ||
          body.target !== 'world' || typeof body.code !== 'string' ||
          !(token.test(body.code) ? dev : sealed.test(body.code)) ||
          typeof body.verifier !== 'string' || !token.test(body.verifier)) return reject('exchange_input');
      let grant: { userId: string; sessionId: string; parent?: string; sessionExpires: number };
      if (token.test(body.code)) {
        const result = consumeGrant(digest(body.code), binding, digest(body.verifier));
        if (!result.grant) return reject(result.reason, 400, 'invalid_grant');
        grant = result.grant;
      } else {
        const opened = openGrant<Sealed>(sealKey, 'code', body.code);
        if (!opened) return reject('unknown_or_replayed', 400, 'invalid_grant');
        if (!(opened.e > Date.now())) return reject('expired', 400, 'invalid_grant');
        if (opened.b !== binding) return reject('binding', 400, 'invalid_grant');
        if (opened.c !== digest(body.verifier)) return reject('verifier', 400, 'invalid_grant');
        if (!markUsed(digest(body.code), opened.e)) return reject('unknown_or_replayed', 400, 'invalid_grant');
        grant = { userId: opened.u, sessionId: opened.s, parent: opened.p, sessionExpires: opened.x };
      }
      if (!await live(grant)) return denied();
      const alias = createHmac('sha256', playerKey).update('game:v1:world\0' + grant.userId).digest('hex');
      const identity: Record<string, string> = {
        playerId: 'p_' + alias, displayName: 'Player ' + alias.slice(0, 6).toUpperCase(),
      };
      if (wantsCheck) identity.check = sealGrant(sealKey, 'check', {
        b: binding, u: grant.userId, s: grant.sessionId, p: grant.parent,
        e: Math.min(Date.now() + checkLifetime, grant.sessionExpires), x: grant.sessionExpires,
      } satisfies Sealed);
      return Response.json(identity, { headers });
    }
    const q = url.searchParams;
    const state = q.get('state') || '';
    const challenge = q.get('challenge') || '';
    const version = q.get('v');
    const params = [...q];
    if (request.method !== 'GET' || !['/auth/game/start', '/auth/game/resume', '/auth/game/cancel'].includes(url.pathname) ||
        params.length !== (version === null ? 3 : 4) || params.some(([k]) => !startKeys.has(k)) ||
        new Set(params.map(([k]) => k)).size !== params.length ||
        (version !== null && version !== '2') || (!dev && version !== '2') ||
        q.get('target') !== 'world' || !token.test(state) ||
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
      resume.search = new URLSearchParams({ target: 'world', challenge, state, ...(version ? { v: version } : {}) }).toString();
      // The Aglit login offers Google, Apple and email sign-in.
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
    const sessionExpires = Date.parse(session.expiresAt);
    const expires = Math.min(Date.now() + 60000, sessionExpires);
    let code: string;
    if (version === '2') {
      code = sealGrant(sealKey, 'code', {
        b: binding, c: challenge, u: session.userId, s: session.sessionId,
        p: session.handoffFrom, e: expires, x: sessionExpires,
      } satisfies Sealed);
    } else {
      code = randomBytes(32).toString('base64url');
      if (!issueGrant(digest(code), { binding, challenge, userId: session.userId,
        sessionId: session.sessionId, parent: session.handoffFrom, expires, sessionExpires })) return limited();
    }
    callback.searchParams.set('code', code);
    return redirect(callback);
  } catch {
    return unavailable();
  }
}
