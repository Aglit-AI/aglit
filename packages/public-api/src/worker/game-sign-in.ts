import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import type { DurableObjectNamespace, KVNamespace } from '@cloudflare/workers-types';
import { createAuthorizationService } from '../services/authorization-service';

type Environment = Parameters<typeof createAuthorizationService>[0] & {
  USER_REGISTRY: KVNamespace;
  SITES_STATE?: DurableObjectNamespace;
  ENVIRONMENT: string;
  AGLIT_TAILSCALE_DOMAIN?: string;
};

// Reviewed deployment pairs. No fallback to a forwarded Host or production.
const deployments = [
  { env: 'development', login: 'https://dev.aglit.ai', world: 'http://localhost:8781' },
  { env: 'staging', login: 'https://staging.aglit.ai', world: '' },
];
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
  const config = deployments.find(row => row.env === env.ENVIRONMENT && row.login === url.origin);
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
    const ns = env.SITES_STATE;
    const secret = env.SESSION_HMAC_SECRET;
    if (!ns || !secret || secret.length < 32) return unavailable();
    const domain = env.AGLIT_TAILSCALE_DOMAIN;
    const world = config.world || (domain && /^tail[a-z0-9]+\.ts\.net$/.test(domain)
      ? 'https://brian.' + domain + ':8443' : '');
    if (!world) return unavailable();
    const binding = 'world:' + world;
    const stub = ns.get(ns.idFromName('game:v1:' + binding));
    const call = (action: string, params: object) => stub.fetch('https://state/game', {
      method: 'POST', body: JSON.stringify({ action, binding, ...params }),
    });
    const limit = await call('limit', { hash: digest(request.headers.get('CF-Connecting-IP') || 'shared') });
    if (!limit.ok) return limit.status === 429 ? limited() : unavailable();

    const auth = createAuthorizationService(env);
    const validate = async (value: string) => {
      const session = await auth.validateSession(value, { throwOnUnavailable: true });
      if (!session) return null;
      if (session.principal && session.principal !== 'human') return false;
      const user = await env.USER_REGISTRY.get<{
        id: string; email: string; disabled?: boolean; disabledAt?: string;
        deletedAt?: string; active?: boolean; isActive?: boolean; status?: string;
      }>('user:' + session.userId, 'json');
      if (!user || user.id !== session.userId || user.disabled || user.disabledAt ||
          user.deletedAt || user.active === false || user.isActive === false ||
          (user.status && user.status !== 'active') ||
          user.email.toLowerCase() !== session.email.toLowerCase()) return false;
      return session.userId;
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
      const result = await call('consume', { hash: digest(body.code), challenge: digest(body.verifier) });
      if (result.status === 403) {
        const { reason } = await result.json() as { reason: string };
        return reject(reason, 400, 'invalid_grant');
      }
      if (!result.ok) return unavailable();
      const grant = await result.json() as { session: string; userId: string };
      if (await validate(grant.session) !== grant.userId) return denied();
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
    const session = auth.extractSessionFromCookie(cookies);
    const userId = session ? await validate(session) : null;
    if (userId === false) return denied();
    if (!session || !userId) {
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
    const issued = await call('issue', { hash: digest(code), challenge, session, userId });
    if (!issued.ok) return issued.status === 429 ? limited() : unavailable();
    callback.searchParams.set('code', code);
    return redirect(callback);
  } catch {
    return unavailable();
  }
}
