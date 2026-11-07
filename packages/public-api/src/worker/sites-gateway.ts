import type { Context } from 'hono';
import type { DurableObjectNamespace } from '@cloudflare/workers-types';
import { teamForDevice, type TeamDefinition } from './team-access-catalog';
import { requestTeamPolicy, type TeamAccessEnv } from './team-access-state';
import {
  configuredPrivateSites, type SitesCatalogEnv, SITES_LOGIN_ORIGIN, isSitesHostname, privateSiteHostname,
  resolvePrivateSite, type PrivateSite,
} from './sites-catalog';
import type { SitesPrincipal, SitesSession } from './sites-state';

export type SitesEnv = TeamAccessEnv & SitesCatalogEnv & { SITES_STATE?: DurableObjectNamespace };
export type AuthorizedPrivateSite = PrivateSite & { team: TeamDefinition; hostname: string; employeeId: string };
export type SitesGatewayDependencies = {
  /** Consolidated Aglit authentication; may render its metadata-free login UI. */
  authenticate(c: Context): Promise<SitesPrincipal | Response>;
  /** Revalidate the original canonical session on every use, including callback. */
  validatePrincipal(c: Context, principal: SitesPrincipal): Promise<boolean>;
  /** Must preserve existing runtime/API authorization; site access adds no tool grants. */
  proxy(c: Context, site: AuthorizedPrivateSite, principal: SitesPrincipal, request: Request): Promise<Response>;
};
const SESSION_COOKIE = '__Host-aglit-site';
const CHALLENGE_COOKIE = '__Host-aglit-site-login';
const TOKEN = /^[a-f0-9]{64}$/;
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const RETURN_LIMIT = 2048;

function randomToken(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, '0')).join('');
}
async function digest(value: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}
function cookie(request: Request, name: string): string | undefined {
  const matches = (request.headers.get('cookie') ?? '').split(';').map(part => part.trim())
    .filter(part => part.startsWith(`${name}=`));
  if (matches.length !== 1) return;
  const value = matches[0].slice(name.length + 1);
  return TOKEN.test(value) ? value : undefined;
}
function setCookie(headers: Headers, name: string, value: string, maxAge: number): void {
  headers.append('Set-Cookie', `${name}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`);
}
function secureResponse(response: Response): Response {
  // Never reconstruct a WebSocket upgrade response: Cloudflare owns its socket.
  if (response.status === 101) return response;
  const headers = new Headers(response.headers);
  for (const name of [...headers.keys()]) if (name.toLowerCase().startsWith('access-control-')) headers.delete(name);
  headers.set('Cache-Control', 'private, no-store');
  headers.set('Referrer-Policy', 'no-referrer');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('X-Frame-Options', 'DENY');
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
/** The encrypted SDK relay never sets browser credentials. */
function sanitizeSiteResponse(response: Response): Response {
  if (response.status === 101) return response;
  const headers = new Headers(response.headers);
  headers.delete('Set-Cookie');
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
function error(status: number): Response {
  return secureResponse(Response.json({ error: status === 401 ? 'Authentication required' : status === 403 ? 'Access denied' :
    status === 404 ? 'Not found' : status === 400 ? 'Invalid request' : 'Site unavailable' }, { status }));
}
function redirect(target: string, cookies: { name: string; value: string; maxAge: number }[] = []): Response {
  const headers = new Headers({ Location: target });
  for (const value of cookies) setCookie(headers, value.name, value.value, value.maxAge);
  return secureResponse(new Response(null, { status: 303, headers }));
}
/** Relative navigation only; reserved gateway routes cannot be return destinations. */
function returnPath(value: string | null): string | undefined {
  const path = value ?? '/';
  if (path.length > RETURN_LIMIT || !path.startsWith('/') || path.startsWith('//') || /[\\\r\n\0]/.test(path)) return;
  const parsed = new URL(path, SITES_LOGIN_ORIGIN);
  if (parsed.origin !== SITES_LOGIN_ORIGIN || parsed.pathname.startsWith('/_sites') ||
      parsed.pathname.startsWith('/remote-access/api') || parsed.pathname.startsWith('/_aglit')) return;
  return `${parsed.pathname}${parsed.search}${parsed.hash}`;
}
function exactQuery(url: URL, allowed: readonly string[], required: readonly string[] = []): boolean {
  return [...url.searchParams.keys()].every(key => allowed.includes(key) && url.searchParams.getAll(key).length === 1) &&
    required.every(key => url.searchParams.has(key));
}
async function authorizedSite(env: SitesEnv, host: string, sites: readonly PrivateSite[]): Promise<AuthorizedPrivateSite | undefined> {
  const site = resolvePrivateSite(host, sites);
  if (!site) return;
  const team = await teamForDevice(env, site.deviceId);
  const employeeId = team?.deviceEmployeeIds?.[site.deviceId] ??
    (team?.managerDeviceId === site.deviceId ? team.managerEmployeeId : undefined);
  return team && employeeId ? { ...site, team, hostname: host, employeeId } : undefined;
}
function binding(site: AuthorizedPrivateSite): string {
  // Changes to tenant, device, name or port invalidate prior site sessions/codes.
  return `${site.team.companyId}:${site.team.teamId}:${site.deviceId}:${site.name}:${site.port}`;
}
async function member(c: Context, site: AuthorizedPrivateSite, principal: SitesPrincipal): Promise<boolean> {
  const result = await requestTeamPolicy<{ authorized: boolean }>(c.env as SitesEnv, site.team, {
    action: 'authorize', email: principal.email, deviceId: site.deviceId,
  });
  return result.authorized === true;
}
async function state<T>(c: Context, site: AuthorizedPrivateSite, body: Record<string, unknown>): Promise<T | Response> {
  const namespace = (c.env as SitesEnv).SITES_STATE;
  if (!namespace) return error(503);
  const response = await namespace.get(namespace.idFromName(`site:v1:${site.hostname}`)).fetch('https://sites-state.internal/state', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...body, binding: binding(site) }),
    signal: AbortSignal.timeout(5000) as unknown as import('@cloudflare/workers-types').AbortSignal,
  });
  if (!response.ok) return error([400, 401, 403, 429].includes(response.status) ? response.status : 503);
  return await response.json() as T;
}
function permittedOrigin(request: Request, origin: string): boolean {
  return request.headers.get('origin') === origin;
}
/** Browser credentials never reach arbitrary site code or select a runtime principal. */
function sanitizeRequest(request: Request): Request {
  const headers = new Headers(request.headers);
  for (const name of [...headers.keys()]) {
    const lower = name.toLowerCase();
    if (['cookie', 'authorization', 'proxy-authorization', 'host', 'forwarded', 'x-forwarded-host', 'x-forwarded-proto'].includes(lower) ||
      lower.startsWith('x-aglit-') || lower.startsWith('x_aglit_')) headers.delete(name);
  }
  return new Request(request, { headers });
}
const html = (value: string) => value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]!));

/** Install before any tunnel, shell or asset fallback. Non-sites hosts return undefined. */
export function createSitesGateway(deps: SitesGatewayDependencies, explicitSites?: readonly PrivateSite[]) {
  return async (c: Context): Promise<Response | undefined> => {
    const url = new URL(c.req.url);
    if (!isSitesHostname(url.hostname)) return;
    if (url.protocol !== 'https:') return error(400);
    try {
      const sites=explicitSites??configuredPrivateSites(c.env as SitesEnv);
      if (url.origin === SITES_LOGIN_ORIGIN) {
        if (c.req.method !== 'GET' || !['/', '/login'].includes(url.pathname)) return error(404);
        const isLogin = url.pathname === '/login';
        if (!exactQuery(url, isLogin ? ['target', 'challenge', 'return_to'] : [])) return error(400);
        const target = url.searchParams.get('target');
        const challenge = url.searchParams.get('challenge');
        const destination = returnPath(url.searchParams.get('return_to'));
        const site = target ? await authorizedSite(c.env as SitesEnv, target, sites) : undefined;
        // Validate redirect inputs before authentication, without disclosing site metadata.
        if (isLogin && target && (!site || !challenge || !TOKEN.test(challenge) || !destination)) return error(400);
        if (isLogin && !target && (url.searchParams.has('target') || challenge || url.searchParams.has('return_to'))) return error(400);
        const principal = await deps.authenticate(c);
        if (principal instanceof Response) return secureResponse(principal);
        if (!await deps.validatePrincipal(c, principal)) return error(401);
        if (site) {
          if (!await member(c, site, principal)) return error(403);
          const code = randomToken();
          const issued = await state(c, site, { action: 'issue', hash: await digest(code), challenge, principal, returnTo: destination });
          if (issued instanceof Response) return issued;
          const callback = new URL(`https://${site.hostname}/_sites/auth/callback`);
          callback.searchParams.set('code', code);
          return redirect(callback.href);
        }
        const links: string[] = [];
        if (sites.length > 64) return error(503);
        for (const entry of sites) {
          const candidate = await authorizedSite(c.env as SitesEnv, privateSiteHostname(entry), sites);
          if (candidate && await member(c, candidate, principal))
            links.push(`<li><a href="https://${html(candidate.hostname)}/_sites/auth/start">${html(candidate.displayName)}</a><p>${html(candidate.description)}</p></li>`);
        }
        const headers = new Headers({ 'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy': "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'" });
        return secureResponse(new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Aglit Sites</title><main><h1>Sites</h1>${links.length ? `<ul>${links.join('')}</ul>` : '<p>No sites are available for your team.</p>'}</main></html>`, { headers }));
      }

      const site = await authorizedSite(c.env as SitesEnv, url.hostname, sites);
      if (!site) return error(404);
      if (url.pathname === '/_sites/auth/start') {
        if (c.req.method !== 'GET' || !exactQuery(url, ['return_to'])) return error(400);
        const destination = returnPath(url.searchParams.get('return_to'));
        if (!destination) return error(400);
        const challenge = randomToken();
        const login = new URL('/login', SITES_LOGIN_ORIGIN);
        login.search = new URLSearchParams({ target: site.hostname, challenge: await digest(challenge), return_to: destination }).toString();
        return redirect(login.href, [{ name: CHALLENGE_COOKIE, value: challenge, maxAge: 300 }]);
      }
      if (url.pathname === '/_sites/auth/callback') {
        if (c.req.method !== 'GET' || !exactQuery(url, ['code'], ['code'])) return error(400);
        const challenge = cookie(c.req.raw, CHALLENGE_COOKIE);
        const code = url.searchParams.get('code');
        if (!challenge || !code || !TOKEN.test(code)) return error(403);
        const sessionToken = randomToken();
        const redeemed = await state<{ session: SitesSession; returnTo: string }>(c, site, {
          action: 'redeem', hash: await digest(code), challenge: await digest(challenge), sessionHash: await digest(sessionToken),
        });
        if (redeemed instanceof Response) return redeemed;
        if (!await deps.validatePrincipal(c, redeemed.session.principal) || !await member(c, site, redeemed.session.principal)) {
          await state(c, site, { action: 'revoke', hash: await digest(sessionToken) });
          return error(403);
        }
        const destination = returnPath(redeemed.returnTo);
        if (!destination) return error(403);
        return redirect(`https://${site.hostname}${destination}`, [
          { name: SESSION_COOKIE, value: sessionToken, maxAge: Math.max(0, Math.floor((redeemed.session.expiresAt - Date.now()) / 1000)) },
          { name: CHALLENGE_COOKIE, value: '', maxAge: 0 },
        ]);
      }
      if (url.pathname.startsWith('/_sites/') && !['/_sites/logout', '/_sites/context', '/_sites/bootstrap', '/_sites/bootstrap.js', '/_sites/worker.js'].includes(url.pathname)) return error(404);
      const sessionToken = cookie(c.req.raw, SESSION_COOKIE);
      const session = sessionToken ? await state<SitesSession>(c, site, { action: 'read', hash: await digest(sessionToken) }) : undefined;
      if (!session || session instanceof Response && session.status === 401) {
        // APIs receive a real 401; only navigations initiate the login journey.
        if (c.req.method === 'GET' && !url.pathname.startsWith('/_aglit') && !url.pathname.startsWith('/remote-access/api') &&
          (!url.pathname.startsWith('/_sites') || url.pathname === '/_sites/bootstrap') &&
          (c.req.header('Sec-Fetch-Mode') === 'navigate' || c.req.header('Accept')?.includes('text/html'))) {
          const destination = url.pathname === '/_sites/bootstrap'
            ? exactQuery(url, []) && '/'
            : returnPath(`${url.pathname}${url.search}`);
          if (!destination) return error(400);
          const start = new URL(`https://${site.hostname}/_sites/auth/start`);
          start.searchParams.set('return_to', destination);
          return redirect(start.href);
        }
        return error(401);
      }
      if (session instanceof Response) return session;
      if (!await deps.validatePrincipal(c, session.principal)) return error(401);
      if (!await member(c, site, session.principal)) return error(403);
      if (c.req.header('Origin') && !permittedOrigin(c.req.raw, url.origin)) return error(403);
      if (url.pathname === '/_sites/context') {
        if (c.req.method !== 'GET' || !exactQuery(url, [])) return error(400);
        return secureResponse(Response.json({ site: { name: site.name, displayName: site.displayName, description: site.description,
          deviceId: site.deviceId, employeeId: site.employeeId },
          user: { email: session.principal.email }, teamId: site.team.teamId }));
      }
      if ((!SAFE_METHODS.has(c.req.method) || c.req.header('Upgrade')?.toLowerCase() === 'websocket') &&
        !permittedOrigin(c.req.raw, url.origin)) return error(403);
      if (url.pathname === '/_sites/logout') {
        if (c.req.method !== 'POST' || !exactQuery(url, [])) return error(400);
        const revoked = await state(c, site, { action: 'revoke', hash: await digest(sessionToken!) });
        if (revoked instanceof Response) return revoked;
        return redirect(SITES_LOGIN_ORIGIN, [{ name: SESSION_COOKIE, value: '', maxAge: 0 }]);
      }
      return secureResponse(sanitizeSiteResponse(await deps.proxy(c, site, session.principal, sanitizeRequest(c.req.raw))));
    } catch {
      // Missing policy/session storage and tunnel failures never become permissive fallbacks.
      return error(503);
    }
  };
}
