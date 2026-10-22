import { Context } from 'hono';
import { createAuthorizationService } from '../services/authorization-service';
import { createSitesGateway } from './sites-gateway';
import type { SitesPrincipal } from './sites-state';
import { ensureUserManagementAuthServices, requireAuth } from './user-management-worker';
import { getTeamManagementActor } from './team-management-access';
import { renderStandaloneSignIn } from './standalone-site-login';
import { dispatchPrivateSiteSdk } from './remote-access/worker-app';
import type { RemoteChatEnv } from './remote-access/contracts';
import { matchRoute } from '@aglit-ai/types';

const LOGIN_COOKIE = '__Host-aglit-sites-login';

/** Central Sites login cannot inherit a sibling's Domain cookie or alternate actor headers. */
function loginContext(c: Context): Context {
  const matches = (c.req.header('cookie') ?? '').split(';').map(value => value.trim())
    .filter(value => value.startsWith(`${LOGIN_COOKIE}=`));
  const value = matches.length === 1 ? matches[0].slice(LOGIN_COOKIE.length + 1) : '';
  const headers = new Headers({ Accept: 'application/json' });
  if (value && value.length <= 8192 && !/[;\s]/.test(value)) headers.set('cookie', `aglit_session_id=${value}`);
  return new Context(new Request(c.req.url, { method: 'GET', headers }), { env: c.env, executionCtx: c.executionCtx });
}

/** Only the central origin sets this host-only login cookie; child sites set their own site session. */
export function normalizeSitesLoginCookies(response: Response): Response {
  // Hono preserves the previous response's cookies when assigning c.res.
  // Normalize that owned response in place so it cannot restore discarded cookies.
  const headers = response.headers;
  const cookies = headers.getSetCookie();
  headers.delete('Set-Cookie');
  for (const value of cookies) {
    if (!value.startsWith('aglit_session_id=')) continue;
    const pair = value.split(';', 1)[0];
    headers.append('Set-Cookie', `${LOGIN_COOKIE}=${pair.slice('aglit_session_id='.length)}; Path=/; Secure; HttpOnly; SameSite=Lax`);
  }
  headers.set('Cache-Control', 'private, no-store');
  return response;
}

export const handlePrivateSites = createSitesGateway({
  authenticate: async c => {
    const auth = loginContext(c);
    ensureUserManagementAuthServices(auth as never);
    let principal: SitesPrincipal | undefined;
    const response = await requireAuth(auth as never, async () => {
      const actor = getTeamManagementActor(auth);
      const user = auth.get('authenticatedUser') as { id?: string } | undefined;
      const sessionId = auth.get('sessionId') as string | undefined;
      if (actor && user?.id && sessionId) principal = { userId: user.id, email: actor.email, sessionId };
    });
    if (principal) return principal;
    if (response instanceof Response && response.status !== 401) return response;
    const url = new URL(c.req.url);
    return renderStandaloneSignIn(c, 'Sites', url.pathname + url.search);
  },
  validatePrincipal: async (c, principal) => {
    const session = await createAuthorizationService(c.env as RemoteChatEnv).validateSession(principal.sessionId, { throwOnUnavailable: true });
    return Boolean(session && session.userId === principal.userId && session.email.trim().toLowerCase() === principal.email);
  },
  proxy: async (c, site, principal, request) => {
    const url = new URL(request.url);
    if (url.pathname === '/remote-access/api' || url.pathname.startsWith('/remote-access/api/')) {
      // Preserve generated paths and query verbatim: endpoint v2 proofs bind originalUrl.
      const path = url.pathname;
      // Unknown endpoints never reach a tunnel; existing runtime schemas own this surface.
      if (!matchRoute(request.method, path, 'remote')) return Response.json({ error: 'Unknown SDK route' }, { status: 404 });
      const session = await createAuthorizationService(c.env as RemoteChatEnv).validateSession(principal.sessionId, { throwOnUnavailable: true });
      if (!session) return Response.json({ error: 'Authentication required' }, { status: 401 });
      const target = new URL(path + url.search, url.origin);
      for (const [key, value] of [['deviceId', site.deviceId], ['workspaceId', site.team.workspaceId]]) {
        if (target.searchParams.has(key) && (target.searchParams.getAll(key).length !== 1 || target.searchParams.get(key) !== value))
          return Response.json({ error: 'Site SDK scope denied' }, { status: 403 });
      }
      const headers = new Headers(request.headers);
      // The gateway reuses only its verified canonical principal. Device channel credentials
      // supplied by the existing encrypted runtime transport still undergo normal admission.
      for (const name of ['x-aglit-remote-session', 'x-aglit-request-nonce', 'x-aglit-request-signature',
        'x-aglit-request-version', 'x-aglit-request-timestamp', 'x-aglit-encrypted',
        'x-aglit-client-instance', 'x-aglit-client-instance-id', 'x-aglit-runtime-session-id', 'x-aglit-device-label']) {
        const value = c.req.raw.headers.get(name); if (value) headers.set(name, value);
      }
      headers.set('x-aglit-resolved-device-id', site.deviceId);
      headers.set('x-aglit-resolved-workspace-id', site.team.workspaceId);
      headers.set('cookie', `aglit_session_id=${principal.sessionId}`);
      headers.set('x-aglit-csrf', session.csrfToken);
      return dispatchPrivateSiteSdk(new Request(target, {
        method: request.method, headers,
        ...(!['GET', 'HEAD'].includes(request.method) ? { body: request.body, duplex: 'half' } : {}),
        signal: request.signal,
      }), c.env as RemoteChatEnv, c.executionCtx);
    }
    if (url.pathname === '/_aglit' || url.pathname.startsWith('/_aglit/'))
      return Response.json({ error: 'Use the generated /remote-access/api contract on this origin' }, { status: 404 });
    if (url.pathname === '/_sites/bootstrap') {
      if (request.method !== 'GET' || url.search)
        return Response.json({ error: 'Invalid bootstrap request' }, { status: 400 });
      return new Response('<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Aglit Site</title></head><body><p id="site-status" role="status">Connecting securely to your computer…</p><main id="site-root"></main><script type="module" src="/_sites/bootstrap.js"></script></body></html>', {
        headers: { 'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy': "default-src 'none'; script-src 'self'; connect-src 'self'; frame-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" },
      });
    }
    if (['/_sites/bootstrap.js', '/_sites/worker.js'].includes(url.pathname)) {
      if (request.method !== 'GET' || url.search) return Response.json({ error: 'Invalid asset request' }, { status: 400 });
      const assets = c.env.ASSETS as { fetch(request: Request): Promise<Response> } | undefined;
      if (!assets) return Response.json({ error: 'Encrypted site assets unavailable' }, { status: 503 });
      // Fixed generic code only: no website content or caller headers reach Assets.
      const asset = await assets.fetch(new Request(new URL(url.pathname, 'https://console.aglit.ai')));
      if (!asset.ok) return Response.json({ error: 'Encrypted site assets unavailable' }, { status: 503 });
      return new Response(asset.body, { headers: { 'Content-Type': 'text/javascript; charset=utf-8',
        'Cache-Control': 'private, no-store', ...(url.pathname === '/_sites/worker.js' ? { 'Service-Worker-Allowed': '/' } : {}) } });
    }
    // Never expose original-device website bytes to this relay. The trusted shell
    // obtains them through the exact same encrypted endpoint channel as web/mobile.
    if (request.method !== 'GET' || request.headers.get('upgrade'))
      return Response.json({ error: 'Authenticated encrypted site channel required' }, { status: 401 });
    const shell = new URL('/_sites/bootstrap', url.origin);
    shell.hash = new URLSearchParams({ path: url.pathname + url.search }).toString();
    return new Response(null, { status: 303, headers: { Location: shell.href } });
  },
});
