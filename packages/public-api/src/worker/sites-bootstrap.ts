import { createAuthenticatedSiteRuntimeFetch, mountEncryptedSite } from '@aglit-ai/sdk/browser';
import { GENERATED_PUBLIC_API_ROUTE_SPECS } from '@aglit-ai/public-api-client/generated-routes';
import type { GeneratedPublicApiRoutes } from '@aglit-ai/public-api-client/generated-routes';

type SiteContext = GeneratedPublicApiRoutes['/_sites/context']['output'];

async function connect() {
  const status = document.getElementById('site-status')!;
  const container = document.getElementById('site-root')!;
  // Application paths/queries remain browser-local, outside the relay request URL.
  const fragment = new URLSearchParams(window.location.hash.slice(1));
  if ([...fragment.keys()].some(key => key !== 'path') || fragment.getAll('path').length > 1)
    throw new Error('Invalid site navigation');
  const initialPath = fragment.get('path') ?? '/';
  const parsed = new URL(initialPath, window.location.origin);
  if (initialPath.length > 8192 || !initialPath.startsWith('/') || initialPath.startsWith('//') || /[\\\r\n\0]/.test(initialPath) ||
      parsed.origin !== window.location.origin || parsed.hash || parsed.pathname.startsWith('/_sites') || parsed.pathname.startsWith('/remote-access/api'))
    throw new Error('Invalid site navigation');
  const route = GENERATED_PUBLIC_API_ROUTE_SPECS['/_sites/context'];
  const response = await fetch(route.pathTemplate, { credentials: 'same-origin', cache: 'no-store', redirect: 'error' });
  if (!response.ok) throw new Error('Sign in with a current team member account to open this site.');
  const context = await response.json() as SiteContext;
  if (!context.site?.name || !context.site.deviceId || !context.site.employeeId || !context.user?.email)
    throw new Error('Verified site scope unavailable');
  const runtimeFetch = await createAuthenticatedSiteRuntimeFetch({ deviceId: context.site.deviceId,
    authenticatedEmail: context.user.email, baseUrl: window.location.origin });
  const surface = await mountEncryptedSite(container, { siteName: context.site.name,
    deviceId: context.site.deviceId, employeeId: context.site.employeeId, initialPath: parsed.pathname + parsed.search + parsed.hash,
    runtimeFetch, workerUrl: '/_sites/worker.js' });
  status.remove();
  document.body.style.margin = '0';
  document.body.style.height = '100vh';
  container.style.height = '100%';
  window.addEventListener('pagehide', () => { void surface.destroy(); }, { once: true });
}

// pagehide releases the owned channel even when the browser retains the page.
// A restored page must establish fresh client custody and endpoint credentials.
window.addEventListener('pageshow', event => { if (event.persisted) window.location.reload(); });

void connect().catch(error => {
  const status = document.getElementById('site-status');
  if (status) status.textContent = error instanceof Error ? error.message : 'Encrypted site connection unavailable';
});
