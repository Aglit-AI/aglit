import { PUBLIC_API_SCHEMA_ROUTE_DEFINITIONS } from '@aglit-ai/types/generated/public-api-types';
import { Hono, type Context } from 'hono';
import { pipelineRemoteBrowserSource } from '@aglit-ai/pipeline-app/remote-browser';
import { canonicalPipelinePagePath } from './pipeline-catalog';
import { isPipelineOperator } from './pipeline-access';
import type { PipelineEnv } from './pipeline-env';
import { pipelineShell } from './pipeline-shell';
import { renderStandaloneSignIn } from './standalone-site-login';

export function isPipelineRequest(url: URL, routedPath: string) {
  return url.hostname === 'pipelines.aglit.ai' || routedPath === '/pipeline' || routedPath.startsWith('/pipeline/') || routedPath === '/api/pipeline' || routedPath.startsWith('/api/pipeline/');
}
export function isPipelinePageRequest(url: URL) {
  return url.hostname === 'pipelines.aglit.ai' && (canonicalPipelinePagePath(url.pathname) !== null || /^\/p\/[a-zA-Z0-9._:-]{1,200}\/[a-zA-Z0-9._:-]{1,200}$/.test(url.pathname));
}
export function authorizePipelineActor(c: Context): Response | undefined {
  const auth = c.get('authContext') as { actor?: { email?: string }; isImpersonating?: boolean; source?: string } | undefined;
  if (!auth) return c.json({ error: 'Human authentication required' }, 401);
  if (auth.isImpersonating || !['session', 'oauth-token'].includes(auth.source || '') || !isPipelineOperator(auth.actor?.email)) return c.json({ error: 'Pipeline access denied' }, 403);
}
export const pipelineApp = new Hono<{
  Bindings: PipelineEnv;
  Variables: { authContext?: { actor?: { email?: string }; isImpersonating?: boolean; source?: string } };
}>();
pipelineApp.use('*', async (c, next) => { c.header('Cache-Control', 'private, no-store'); await next(); });
function renderPipelinePage(c: Context) {
  if (new URL(c.req.url).hostname !== 'pipelines.aglit.ai') return c.json({ error: 'Not found' }, 404);
  const nonce = crypto.randomUUID();
  c.header('Content-Security-Policy', `default-src 'none'; script-src 'nonce-${nonce}' 'wasm-unsafe-eval'; style-src 'nonce-${nonce}'; img-src 'self' data: blob:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`);
  return c.html(pipelineShell(nonce));
}
pipelineApp.use('*', async (c, next) => {
  const url = new URL(c.req.url);
  if (c.req.method === 'GET' && url.hostname === 'pipelines.aglit.ai' && url.pathname !== '/pipeline' && isPipelinePageRequest(url)) return renderPipelinePage(c);
  return next();
});
pipelineApp.get('/pipeline/remote-client.js', c => {
  c.header('Content-Type', 'text/javascript; charset=utf-8'); c.header('X-Content-Type-Options', 'nosniff');
  return c.body(pipelineRemoteBrowserSource);
});
pipelineApp.get('/pipeline/login', c => renderStandaloneSignIn(c, 'Pipelines', '/'));
pipelineApp.get('/pipeline', renderPipelinePage);

// Explicit metadata-free terminal exceptions for schema-owned retired operations.
// Unknown paths/methods and the current Remote Access transport retain normal auth.
const retiredRoutes = PUBLIC_API_SCHEMA_ROUTE_DEFINITIONS.filter(route =>
  route.externalPath === '/api/pipeline' || route.externalPath.startsWith('/api/pipeline/'));
export function isRetiredCloudPipelineRequest(request: Request): boolean {
  const pathname = new URL(request.url).pathname;
  return retiredRoutes.some(route => route.methods.some(method => method === request.method) &&
    new RegExp('^' + route.externalPath.replace(/:[^/]+/g, '[^/]+') + '/?$').test(pathname));
}
export function retiredCloudPipelineResponse(): Response {
  return Response.json({ error: 'cloud_pipeline_retired',
    message: 'Pipelines are stored and controlled on your computers. Use Remote Access.' },
    { status: 410, headers: { 'Cache-Control': 'private, no-store' } });
}

// Current UI discovers devices through /users/me/remote-pipeline-devices and reads
// /remote-access/api/pipelines with an explicit device over the encrypted transport.
for (const route of retiredRoutes) {
  pipelineApp.on(route.methods, route.externalPath, retiredCloudPipelineResponse);
}
