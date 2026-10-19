import { canonicalPipelinePagePath, pipelinePageRoutes } from './pipeline-catalog';
import { pipelineRunnerScope } from './pipeline-runner-auth';
import { isPipelineOperator } from './pipeline-access';
import { parseControl } from './pipeline-policy';
import { Hono, type Context } from 'hono';
import { parsePipelineCommand, strictObject } from './pipeline-contract';
import { github, type PipelineEnv } from './pipeline-state';
import { pipelineShell } from './pipeline-shell';
export function isPipelineRequest(url: URL, routedPath: string) { return url.hostname === 'pipeline.aglit.ai' || routedPath === '/pipeline' || routedPath.startsWith('/pipeline/') || routedPath.startsWith('/api/pipeline'); }
export function isPipelinePageRequest(url:URL){return url.pathname==='/pipeline'||url.hostname==='pipeline.aglit.ai'&&canonicalPipelinePagePath(url.pathname)!==null;}
/** Private Agle bridge only. Forwarded IPs and claimed Tailscale identities never grant access. */
export async function isPipelineIngress(request: Request, env: PipelineEnv): Promise<boolean> {
  if (!env.PIPELINE_INGRESS_TOKEN) return false;
  const supplied = request.headers.get('x-aglit-pipeline-ingress') || '';
  const hash = async (value:string) => new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value)));
  const a=await hash(supplied),b=await hash(env.PIPELINE_INGRESS_TOKEN);
  let difference=0;for(let i=0;i<a.length;i++)difference|=a[i]^b[i];return difference===0;
}
export async function isPipelineRunner(request:Request,env:PipelineEnv) { return Boolean(await pipelineRunnerScope(request,env)); }
/** Called only inside the parent's consolidated authentication boundary. */
export function authorizePipelineActor(c: Context): Response | undefined {
  const auth = c.get('authContext') as { actor?:{email?:string}; isImpersonating?:boolean; source?:string } | undefined;
  if (!auth) return c.json({error:'Human authentication required'},401);
  if (auth.isImpersonating || !['session','oauth-token'].includes(auth.source||'') || !isPipelineOperator(auth.actor?.email)) return c.json({error:'Pipeline access denied'},403);
}
async function state(c: Context, operation:string, body:unknown = {}) {
  const env = c.env as PipelineEnv;
  if (!env.PIPELINE_STATE) return c.json({error:'Pipeline storage is not configured'},503);
  const result = await env.PIPELINE_STATE.get(env.PIPELINE_STATE.idFromName('pipeline-v1')).fetch('https://pipeline.internal/',{method:'POST',body:JSON.stringify({operation,body,actor: (c.get('authContext') as {actor?:{email?:string}} | undefined)?.actor?.email?.trim().toLowerCase()})});
  return new Response(result.body as unknown as BodyInit,{status:result.status,headers:{'content-type':'application/json','cache-control':'private, no-store'}});
}
export const pipelineApp = new Hono<{Bindings:PipelineEnv}>();
pipelineApp.use('*',async(c,next)=>{
  if(c.req.path==='/api/pipeline/runner/connection'&&c.req.header('Upgrade')?.toLowerCase()==='websocket'){await next();if(c.res.status!==101)c.header('Cache-Control','private, no-store');}
  else{c.header('Cache-Control','private, no-store');await next();}
});
function renderPipelinePage(c:Context){
  const nonce=crypto.randomUUID();c.header('Content-Security-Policy',`default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`);
  return c.html(pipelineShell(nonce));
}
// The parent has already enforced the same human/operator authentication.
// These closed page aliases introduce no API or public authorization exception.
pipelineApp.use('*',async(c,next)=>{const url=new URL(c.req.url);if(c.req.method==='GET'&&url.hostname==='pipeline.aglit.ai'&&url.pathname!=='/pipeline'&&isPipelinePageRequest(url))return renderPipelinePage(c);return next();});
pipelineApp.get('/pipeline/login', c => {
  const nonce=crypto.randomUUID();c.header('Content-Security-Policy',`default-src 'none'; script-src 'nonce-${nonce}'; base-uri 'none'; frame-ancestors 'none'`);
  const consoleOrigin=new URL(c.req.url).origin==='https://console.aglit.ai';
  // Keep the management return compatible with the currently deployed login
  // page while clean-path support rolls out independently on the website.
  const returnBase=consoleOrigin?'https://console.aglit.ai/pipeline':'https://pipeline.aglit.ai/pipeline';
  const signIn='https://aglit.ai/?login=1&redirectTo='+encodeURIComponent(returnBase);
  // Fragments never reach the server. Preserve legacy deep links through the
  // existing login handoff, accepting only code-owned package/flow names.
  return c.html(`<!doctype html><html lang="en"><meta charset="utf-8"><title>Sign in to Pipeline</title><p>Continue to Aglit sign-in.</p><a href="${signIn.replaceAll('&','&amp;')}">Sign in</a><script nonce="${nonce}">const pages=${JSON.stringify(pipelinePageRoutes)},returnBase=${JSON.stringify(returnBase)};let name='';try{name=decodeURIComponent(location.hash.slice(1));}catch{}const page=pages.find(page=>page.name===name||page.aliases.includes('/'+name));location.replace('https://aglit.ai/?login=1&redirectTo='+encodeURIComponent(returnBase+(page?'#'+page.name:'')));</script></html>`);
});
pipelineApp.get('/pipeline',renderPipelinePage);
pipelineApp.get('/api/pipeline', c => state(c,'snapshot'));
pipelineApp.get('/api/pipeline/native-recovery-capabilities',c=>state(c,'recovery-capabilities'));
pipelineApp.get('/api/pipeline/commits', async c => {
  // Native source observations include exact adapter capabilities; a direct
  // GitHub listing alone cannot authorize store actions.
  const observed=await state(c,'source');
  if(observed.ok||!c.env.PIPELINE_GITHUB_TOKEN)return observed;
  try { const commits=await (await github(c.env,'/commits?sha=master&per_page=20')).json() as {sha:string;html_url:string;commit:{message:string;committer:{date:string}}}[];
    const runtimeBranches: {name:string;sha:string}[]=[];
    return c.json({branch:'master',headSha:commits[0]?.sha ?? null,checkedAt:Date.now(),runtimeBranches,commits:commits.map(commit=>({sha:commit.sha,message:commit.commit.message.split('\n')[0],committedAt:commit.commit.committer.date,url:commit.html_url}))});
  } catch {return c.json({error:'GitHub commits unavailable; check backend credential'},503);}
});
pipelineApp.post('/api/pipeline/commands',async c=>{
  if(c.req.header('Origin')!==new URL(c.req.url).origin)return c.json({error:'Same-origin command required'},403);
  if(Number(c.req.header('Content-Length')||0)>4096)return c.json({error:'Command too large'},400);
  try { const text=await c.req.text();if(text.length>4096)throw Error('Command too large');return state(c,'command',parsePipelineCommand(JSON.parse(text))); }
  catch(error){return c.json({error:error instanceof Error?error.message:'Invalid command'},400);}
});
pipelineApp.post('/api/pipeline/controls',async c=>{
  if(c.req.header('Origin')!==new URL(c.req.url).origin)return c.json({error:'Same-origin policy update required'},403);
  try {const text=await c.req.text();if(text.length>8192)throw Error('Policy too large');return state(c,'control',parseControl(JSON.parse(text)));}
  catch(error){return c.json({error:error instanceof Error?error.message:'Invalid policy'},400);}
});
pipelineApp.get('/api/pipeline/runner/connection',async c=>{
  if (!await pipelineRunnerScope(c.req.raw,c.env)) return c.json({error:'Runner authentication required'},401);
  if (!c.env.PIPELINE_STATE) return c.json({error:'Pipeline storage is not configured'},503);
  return c.env.PIPELINE_STATE.get(c.env.PIPELINE_STATE.idFromName('pipeline-v1')).fetch(c.req.raw as never) as unknown as Promise<Response>;
});
pipelineApp.post('/api/pipeline/runner',async c=>{
  const scope=await pipelineRunnerScope(c.req.raw,c.env);
  if(!scope)return c.json({error:'Runner authentication required'},401);
  try { const text=await c.req.text();if(text.length>128000)throw Error('Runner payload too large');const body=JSON.parse(text);
    const featureFields:Record<string,string[]>={'feature-pending':['action','platform','nativeDeviceId'],'feature-claim':['action','deploymentId','deviceId','expectedRevision'],'feature-attempt':['action','deploymentId','deviceId','expectedRevision','lease','step'],'feature-observe':['action','deploymentId','deviceId','expectedRevision','lease','observation'],'feature-block':['action','deploymentId','deviceId','expectedRevision','lease','reason']};
    const hostFields:Record<string,string[]>={'host-feature-pending':['action','platform','nativeDeviceId'],'host-feature-claim':['action','deploymentId','deviceId','expectedRevision'],'host-feature-observe':['action','deploymentId','deviceId','expectedRevision','lease','observation'],'host-feature-block':['action','deploymentId','deviceId','expectedRevision','lease','reason']};
    const listenerFields:Record<string,string[]>={'listener-prepare':['action','jobId','lease','planDigest','oldPid','listenerKind','profile','initialCommandListener'],'listener-attempt':['action','jobId','lease','ticket','planDigest','listenerKind'],'listener-status':['action','jobId','lease','ticket','planDigest','listenerKind'],'listener-ready':['action','jobId','ticket','planDigest','source','pid','birthDigest','listenerKind']};
    strictObject(body,(body?.action==='retention-candidates'?['action','scope']:body?.action==='retention-authorize'?['action','jobId','expectedUpdatedAt','scope']:undefined)??(body?.action==='claim'?['action','platform','nativeDeviceId']:undefined)??(body?.action==='claim-build'?['action','jobId','platform','listenerCapability','listenerSource']:undefined)??(body?.action==='cd-cursor'?['action']:body?.action==='cd-report'?['action','baseSha','headSha','checkedAt','paths','truncated']:undefined)??hostFields[body?.action]??listenerFields[body?.action]??featureFields[body?.action]??['action','jobId','platform','lease','success','error','results','build','source','observations','reconciliation','maintenance','maintenanceCapacity','completions','resourceReceipt','hostControllerReceipts','listenerHandoffInspection']);return state(c,scope,body); }
  catch{return c.json({error:'Invalid runner payload'},400);}
});
