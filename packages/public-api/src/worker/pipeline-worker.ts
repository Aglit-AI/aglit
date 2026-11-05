import { PUBLIC_API_SCHEMA_ROUTE_DEFINITIONS } from '@aglit-ai/types/generated/public-api-types';
import { Hono, type Context } from 'hono';
import { pipelineRemoteBrowserSource } from '@aglit-ai/pipeline-app/remote-browser';
import { canonicalPipelinePagePath } from './pipeline-catalog';
import { isPipelineOperator } from './pipeline-access';
import { pipelineRunnerScope } from './pipeline-runner-auth';
import type { PipelineEnv } from './pipeline-env';
import { pipelineShell } from './pipeline-shell';
import { renderStandaloneSignIn } from './standalone-site-login';

export function isPipelineRequest(url: URL, routedPath: string) {
  return url.hostname === 'pipelines.aglit.ai' || routedPath === '/pipeline' || routedPath.startsWith('/pipeline/') || routedPath === '/api/pipeline' || routedPath.startsWith('/api/pipeline/');
}
export function isPipelinePageRequest(url: URL) {
  return url.hostname === 'pipelines.aglit.ai' && (canonicalPipelinePagePath(url.pathname) !== null || /^\/p\/[a-zA-Z0-9._:-]{1,200}\/[a-zA-Z0-9._:-]{1,200}$/.test(url.pathname));
}
/** Retained only to authenticate old callers before returning their terminal 410. */
export async function isPipelineIngress(request: Request, env: PipelineEnv): Promise<boolean> {
  if (!env.PIPELINE_INGRESS_TOKEN) return false;
  const hash = async (value: string) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
  const a = await hash(request.headers.get('x-aglit-pipeline-ingress') || ''), b = await hash(env.PIPELINE_INGRESS_TOKEN);
  let difference = 0; for (let i = 0; i < a.length; i++) difference |= a[i] ^ b[i];
  return difference === 0;
}
export async function isPipelineRunner(request: Request, env: PipelineEnv) { return Boolean(await pipelineRunnerScope(request, env)); }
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

// One read-only export of original application values before deleting the
// existing namespace. The parent still requires the verified Allen operator.
pipelineApp.get('/api/pipeline/retirement-archive', async c => {
  if (new URL(c.req.url).search) return c.json({ error: 'Archive query is not accepted' }, 400);
  const denial = authorizePipelineActor(c as Context); if (denial) return denial;
  if (!c.env.PIPELINE_STATE) return c.json({ error: 'cloud_pipeline_retired' }, 410);
  const actor = (c.get('authContext') as { actor?: { email?: string } }).actor?.email?.trim().toLowerCase();
  const result = await c.env.PIPELINE_STATE.get(c.env.PIPELINE_STATE.idFromName('pipeline-v1')).fetch('https://pipeline.internal/', {
    method: 'POST', body: JSON.stringify({ operation: 'retirement-archive', actor }),
  });
  const headers = new Headers({ 'content-type': 'application/json', 'cache-control': 'private, no-store' });
  if (result.ok) headers.set('content-disposition', 'attachment; filename="pipeline-durable-object-kv.json"');
  return new Response(result.body as unknown as BodyInit, { status: result.status, headers });
});

// Current UI discovers devices through /users/me/remote-pipeline-devices and reads
// /remote-access/api/pipelines with an explicit device over the encrypted transport.
// Old cloud callers get a terminal response without any KV/DO access.
for (const route of PUBLIC_API_SCHEMA_ROUTE_DEFINITIONS) {
  if (route.externalPath !== '/api/pipeline' && !route.externalPath.startsWith('/api/pipeline/')) continue;
  if (route.externalPath === '/api/pipeline/retirement-archive') continue;
  pipelineApp.on(route.methods, route.externalPath.replace(/\{([^}]+)\}/g, ':$1'), c => c.json({
    error: 'cloud_pipeline_retired', message: 'Pipelines are stored and controlled on your computers. Use Remote Access.',
  }, 410));
}
