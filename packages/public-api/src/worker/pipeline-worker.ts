import type { KVNamespace } from '@cloudflare/workers-types';
import { packageCdRunner, packageCdReportSources, parsePackageCdReport, parsePackageCdRunnerReport, parsePackageCdGate, parsePackageCdGateChange, packageCdGateKey, packageCdGateStages, parsePipelineRunPacket, parsePipelineLogPacket, pipelineRunKey, pipelineLogKey } from '../../../pipeline-app/src/package-cd-report.cjs';
import { readPackageCdRunnerJson, readPackageCdRunnerReport } from './pipeline-package-cd-auth';
import { macPackagePublicationPrincipal } from './pipeline-package-publication-auth';
import { parsePackagePublicationRequest } from '../../../../scripts/deploy/package-publication.cjs';
import { readPackageCdBuilds, requestPackageCdBuild } from './pipeline-package-cd-build';
import { readEglitPackageCdRecovery, readPackageCdRecoveries, requestPackageCdRecovery } from './pipeline-package-cd-recovery';
import {parseStoreReviewNote} from './pipeline-mobile-stores';
import { readPipelineModel, readPipelineRuns, readPipelineRun, readPipelineLogs, publishPipelineRun, publishPipelineLogs, pipelineScope } from './pipeline-read-model';
import { pipelineArchiveScope, validatePipelineArchiveCursor } from './pipeline-archived-history';
import { canonicalPipelinePagePath } from './pipeline-catalog';
import { pipelineRunnerScope } from './pipeline-runner-auth';
import { isPipelineOperator } from './pipeline-access';
import {parseDeviceServiceControl} from './pipeline-device-protocol';
import { parseControl } from './pipeline-policy';
import { Hono, type Context } from 'hono';
import { parsePipelineCommand, strictObject } from './pipeline-contract';
import { github, type PipelineEnv } from './pipeline-state';
import { pipelineRemoteBrowserSource } from '@aglit-ai/pipeline-app/remote-browser';
import { pipelineShell } from './pipeline-shell';
import { renderStandaloneSignIn } from './standalone-site-login';
export function isPipelineRequest(url: URL, routedPath: string) { return url.hostname === 'pipelines.aglit.ai' || routedPath === '/pipeline' || routedPath.startsWith('/pipeline/') || routedPath.startsWith('/api/pipeline'); }
export function isPipelinePageRequest(url:URL){return url.hostname==='pipelines.aglit.ai'&&(canonicalPipelinePagePath(url.pathname)!==null || /^\/p\/[a-zA-Z0-9._:-]{1,200}\/[a-zA-Z0-9._:-]{1,200}$/.test(url.pathname));}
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
  // Legacy page URLs redirect in the consolidated boundary. Never serve a
  // second Pipeline shell on the console, a vanity host or a local API origin.
  if(new URL(c.req.url).hostname!=='pipelines.aglit.ai')return c.json({error:'Not found'},404);
  const nonce=crypto.randomUUID();c.header('Content-Security-Policy',`default-src 'none'; script-src 'nonce-${nonce}' 'wasm-unsafe-eval'; style-src 'nonce-${nonce}'; img-src 'self' data: blob:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`);
  return c.html(pipelineShell(nonce));
}
// The parent has already enforced the same human/operator authentication.
// These closed page aliases introduce no API or public authorization exception.
pipelineApp.use('*',async(c,next)=>{const url=new URL(c.req.url);if(c.req.method==='GET'&&url.hostname==='pipelines.aglit.ai'&&url.pathname!=='/pipeline'&&isPipelinePageRequest(url))return renderPipelinePage(c);return next();});
pipelineApp.get('/pipeline/remote-client.js', c => {
  c.header('Content-Type', 'text/javascript; charset=utf-8');
  c.header('X-Content-Type-Options', 'nosniff');
  return c.body(pipelineRemoteBrowserSource);
});
pipelineApp.get('/pipeline/login', c => renderStandaloneSignIn(c,'Pipelines','/'));
pipelineApp.get('/pipeline',renderPipelinePage);
function pipelineKv(c: Context) {
  return (c.env as PipelineEnv & {SCOPED_REMOTE_DEVICES?: KVNamespace}).SCOPED_REMOTE_DEVICES;
}
pipelineApp.get('/api/pipeline/pipelines', async c => {
  if (new URL(c.req.url).search) return c.json({error: 'Invalid pipeline query'}, 400);
  const kv = pipelineKv(c); if (!kv) return c.json({error: 'Pipeline status storage unavailable'}, 503);
  try { return c.json(await readPipelineModel(kv)); } catch { return c.json({error: 'Pipeline status storage unavailable'}, 503); }
});
pipelineApp.get('/api/pipeline/runs', async c => {
  const query = new URL(c.req.url).searchParams, pipelineId = query.get('pipelineId'), cursor = query.get('cursor'), requestedLimit = query.get('limit'), limit = requestedLimit === null ? 25 : Number(requestedLimit);
  if ([...query.keys()].some(key => !['pipelineId', 'cursor', 'limit'].includes(key)) || query.getAll('pipelineId').length !== 1 || query.getAll('cursor').length > 1 || query.getAll('limit').length > 1 || requestedLimit !== null && !/^[1-9][0-9]{0,2}$/.test(requestedLimit) || !Number.isSafeInteger(limit) || limit < 1 || limit > 100 || !pipelineId || cursor !== null && (!cursor.length || cursor.length > 2048 || /[\u0000-\u0020\u007f]/.test(cursor))) return c.json({error: 'Invalid run query'}, 400);
  try { pipelineScope(pipelineId); } catch { return c.json({error: 'Invalid pipeline scope'}, 400); }
  const kv = pipelineKv(c); if (!kv) return c.json({error: 'Pipeline history storage unavailable'}, 503);
  try { return c.json(await readPipelineRuns(kv, pipelineId, cursor ?? undefined, limit)); } catch { return c.json({error: 'Pipeline history storage unavailable'}, 503); }
});
pipelineApp.get('/api/pipeline/runs/:runId', async c => {
  if (new URL(c.req.url).search) return c.json({error: 'Invalid run query'}, 400);
  try { pipelineRunKey(c.req.param('runId')); } catch { return c.json({error: 'Invalid run'}, 400); }
  const kv = pipelineKv(c); if (!kv) return c.json({error: 'Pipeline history storage unavailable'}, 503);
  try { const run = await readPipelineRun(kv, c.req.param('runId')); return run ? c.json(run) : c.json({error: 'Run unavailable'}, 404); } catch { return c.json({error: 'Pipeline history storage unavailable'}, 503); }
});
pipelineApp.get('/api/pipeline/runs/:runId/steps/:attemptId/logs', async c => {
  const query = new URL(c.req.url).searchParams, value = query.get('after'), after = value === null ? 0 : Number(value);
  if ([...query.keys()].some(key => key !== 'after') || query.getAll('after').length > 1 || value !== null && !/^(?:0|[1-9][0-9]*)$/.test(value) || !Number.isSafeInteger(after) || after < 0) return c.json({error: 'Invalid log cursor'}, 400);
  try { pipelineLogKey(c.req.param('runId'), c.req.param('attemptId')); } catch { return c.json({error: 'Invalid log scope'}, 400); }
  const kv = pipelineKv(c); if (!kv) return c.json({error: 'Pipeline log storage unavailable'}, 503);
  try { return c.json(await readPipelineLogs(kv, c.req.param('runId'), c.req.param('attemptId'), after)); } catch { return c.json({error: 'Pipeline log storage unavailable'}, 503); }
});
pipelineApp.get('/api/pipeline/archived-history', c => {
  const query = new URL(c.req.url).searchParams, packageName = query.get('packageName'), cursor = query.get('cursor');
  if ([...query.keys()].some(key => !['packageName', 'cursor'].includes(key)) || query.getAll('packageName').length !== 1 || query.getAll('cursor').length > 1) return c.json({error: 'Invalid archive scope'}, 400);
  try { pipelineArchiveScope(packageName); validatePipelineArchiveCursor(cursor ?? undefined); }
  catch { return c.json({error: 'Invalid archive scope'}, 400); }
  return state(c, 'archived-history', {packageName, ...(cursor !== null ? {cursor} : {})});
});
pipelineApp.get('/api/pipeline/workflow-history',c=>{
  const query=new URL(c.req.url).searchParams,name=query.get('package');
  if([...query.keys()].some(key=>key!=='package')||query.getAll('package').length!==1||(name!=='desktop-app'&&name!=='host-app'&&name!=='mobile-app'))return c.json({error:'Invalid package scope'},400);
  return state(c,'workflow-history',{packageName:name});
});
// Only the parent consolidated credential boundary can install this fixed owner.
pipelineApp.post('/api/pipeline/package-cd/runners/eglit/report', async c => {
  if(c.get('packageCdRunner' as never)!==packageCdRunner)return c.json({error:'Queue credential required'},401);
  if(new URL(c.req.url).search)return c.json({error:'Invalid report query'},400);
  let report:Awaited<ReturnType<typeof readPackageCdRunnerReport>>;
  try {report=await readPackageCdRunnerReport(c.req.raw);}
  catch(error){return c.json({error:'Invalid queue report'},error instanceof RangeError?413:400);}
  const kv=(c.env as PipelineEnv & {SCOPED_REMOTE_DEVICES?:KVNamespace}).SCOPED_REMOTE_DEVICES;
  if(!kv)return c.json({error:'Package status storage unavailable'},503);
  try{await kv.put(packageCdRunner.key,JSON.stringify(report));return c.body(null,204);}
  catch{return c.json({error:'Package status storage unavailable'},503);}
});
pipelineApp.post('/api/pipeline/package-cd/runners/eglit/execution', async c => {
  if (c.get('packageCdRunner' as never) !== packageCdRunner) return c.json({error: 'Queue credential required'}, 401);
  if (new URL(c.req.url).search) return c.json({error: 'Invalid execution query'}, 400);
  let packet: ReturnType<typeof parsePipelineRunPacket>;
  try {
    packet = await readPackageCdRunnerJson(c.req.raw, parsePipelineRunPacket);
    if (packet.runnerId !== packageCdRunner.id || !Object.hasOwn(packageCdRunner.targets, packet.targetId) || packet.execution.run.pipelineId !== packet.runnerId + ':' + packet.targetId || packet.execution.steps.some(step => !packageCdRunner.stages.includes(step.id))) throw Error('Invalid execution scope');
  } catch (error) { return c.json({error: 'Invalid queue execution'}, error instanceof RangeError ? 413 : 400); }
  const kv = pipelineKv(c); if (!kv) return c.json({error: 'Pipeline history storage unavailable'}, 503);
  try { await publishPipelineRun(kv, packet); return c.body(null, 204); } catch { return c.json({error: 'Queue execution could not be stored'}, 409); }
});
pipelineApp.post('/api/pipeline/package-cd/runners/eglit/logs', async c => {
  if (c.get('packageCdRunner' as never) !== packageCdRunner) return c.json({error: 'Queue credential required'}, 401);
  if (new URL(c.req.url).search) return c.json({error: 'Invalid log query'}, 400);
  let packet: ReturnType<typeof parsePipelineLogPacket>;
  try {
    packet = await readPackageCdRunnerJson(c.req.raw, parsePipelineLogPacket);
    if (packet.runnerId !== packageCdRunner.id || !Object.hasOwn(packageCdRunner.targets, packet.targetId)) throw Error('Invalid log scope');
  } catch (error) { return c.json({error: 'Invalid queue logs'}, error instanceof RangeError ? 413 : 400); }
  const kv = pipelineKv(c); if (!kv) return c.json({error: 'Pipeline log storage unavailable'}, 503);
  try { await publishPipelineLogs(kv, packet); return c.body(null, 204); } catch { return c.json({error: 'Queue logs could not be stored'}, 409); }
});
pipelineApp.get('/api/pipeline/package-cd/runners/eglit/gates', async c => {
  if(c.get('packageCdRunner' as never)!==packageCdRunner)return c.json({error:'Queue credential required'},401);
  const query=new URL(c.req.url).searchParams,target=query.get('targetId'),stage=query.get('stage');
  if([...query.keys()].some(key=>!['targetId','stage'].includes(key))||query.getAll('targetId').length!==1||query.getAll('stage').length!==1||!target||!Object.hasOwn(packageCdRunner.targets,target)||!stage||!packageCdRunner.stages.includes(stage))return c.json({error:'Invalid gate scope'},400);
  const kv=(c.env as PipelineEnv & {SCOPED_REMOTE_DEVICES?:KVNamespace}).SCOPED_REMOTE_DEVICES;
  if(!kv)return c.json({error:'Package gate storage unavailable'},503);
  try{return c.json(parsePackageCdGate(await kv.get(packageCdGateKey(packageCdRunner.key,target,stage))));}
  catch{return c.json({error:'Package gate storage unavailable'},503);}
});
pipelineApp.get('/api/pipeline/package-cd/runners/eglit/recovery', readEglitPackageCdRecovery);
pipelineApp.post('/api/pipeline/package-cd/recovery', requestPackageCdRecovery);
pipelineApp.post('/api/pipeline/package-cd/build-current', requestPackageCdBuild);
pipelineApp.get('/api/pipeline/package-cd', async c => {
  const query = new URL(c.req.url).searchParams, key = query.get('key') ?? 'package-cd:agle';
  if ([...query.keys()].some(name => name !== 'key') || query.getAll('key').length > 1 || !packageCdReportSources.some(source => source.key === key)) return c.json({error:'Invalid report key'},400);
  const kv = (c.env as PipelineEnv & {SCOPED_REMOTE_DEVICES?:KVNamespace}).SCOPED_REMOTE_DEVICES;
  if (!kv) return c.json({error:'Package status storage unavailable'},503);
  try {
    const text = await kv.get(key);
    if (text === null) return c.json({key,report:null,gates:[],recoveries:[],builds:[],mobileStoreObservationsVersion:1});
    let report:ReturnType<typeof parsePackageCdReport>;
    try { report=key===packageCdRunner.key?parsePackageCdRunnerReport(text):parsePackageCdReport(text); } catch { return c.json({key,report:null,gates:[],recoveries:[],builds:[],mobileStoreObservationsVersion:1}); }
    const gates=await Promise.all(report.targets.flatMap(target=>(key===packageCdRunner.key?packageCdRunner.stages:packageCdGateStages(target)).map(async stage=>{
      try { const value=parsePackageCdGate(await kv.get(packageCdGateKey(key,target.id,stage)));if(value.revision===0&&target.gateObservations?.some(gate=>gate.stage===stage&&gate.revision===0&&gate.enabled===false))value.enabled=false;return {targetId:target.id,stage,available:true,value}; }
      catch { return {targetId:target.id,stage,available:false}; }
    })));
    const recoveries=await readPackageCdRecoveries(kv,key,report.targets);
    const builds=await readPackageCdBuilds(kv,key,report.targets);
    return c.json({key,report,gates,recoveries,builds,mobileStoreObservationsVersion:1});
  } catch { return c.json({error:'Package status storage unavailable'},503); }
});
pipelineApp.post('/api/pipeline/package-cd/gates', async c => {
  // Parent operator authentication validates session CSRF before this mutation.
  if(c.req.header('Origin')!==new URL(c.req.url).origin)return c.json({error:'Same-origin gate control required'},403);
  let input:ReturnType<typeof parsePackageCdGateChange>;
  try { const text=await c.req.text();if(text.length>2048)throw Error('Too large');input=parsePackageCdGateChange(JSON.parse(text)); }
  catch { return c.json({error:'Invalid package progression setting'},400); }
  if(!packageCdReportSources.some(source=>source.key===input.key))return c.json({error:'Invalid report key'},400);
  const kv=(c.env as PipelineEnv & {SCOPED_REMOTE_DEVICES?:KVNamespace}).SCOPED_REMOTE_DEVICES;
  if(!kv)return c.json({error:'Package gate storage unavailable'},503);
  try {
    if(input.key===packageCdRunner.key){
      if(!Object.hasOwn(packageCdRunner.targets,input.targetId)||!packageCdRunner.stages.includes(input.stage))return c.json({error:'Target or stage is not declared by this runner'},400);
    }else{
      const report=parsePackageCdReport(await kv.get(input.key) ?? '');
      if(!report.targets.some(target=>target.id===input.targetId&&packageCdGateStages(target).includes(input.stage)))return c.json({error:'Target or stage is not declared by this runner'},400);
    }
    const key=packageCdGateKey(input.key,input.targetId,input.stage),previous=parsePackageCdGate(await kv.get(key));
    if(previous.revision!==input.expectedRevision)return c.json({error:'Observed setting changed; refresh before editing'},409);
    const value={revision:previous.revision+1,enabled:input.enabled,updatedAt:new Date().toISOString()};
    // KV is eventually consistent. This revision check is not an atomic compare-and-swap.
    await kv.put(key,JSON.stringify(value));
    return c.json({targetId:input.targetId,stage:input.stage,available:true,value});
  } catch { return c.json({error:'Package gate storage unavailable'},503); }
});
pipelineApp.get('/api/pipeline', c => state(c,'snapshot'));
pipelineApp.get('/api/pipeline/service-status',c=>state(c,'service-status'));
pipelineApp.post('/api/pipeline/service-controls',async c=>{
  if(c.req.header('Origin')!==new URL(c.req.url).origin)return c.json({error:'Same-origin service control required'},403);
  try{const text=await c.req.text();if(text.length>4096)throw Error('Service control too large');return state(c,'service-control',parseDeviceServiceControl(JSON.parse(text)));}
  catch(error){return c.json({error:error instanceof Error?error.message:'Invalid service control'},400);}
});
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
pipelineApp.post('/api/pipeline/store-review-note',async c=>{
  if(c.req.header('Origin')!==new URL(c.req.url).origin)return c.json({error:'Same-origin reviewer message required'},403);
  try {const text=await c.req.text();if(text.length>8192)throw Error('Reviewer message too large');return state(c,'store-review-note',parseStoreReviewNote(JSON.parse(text)));}
  catch(error){return c.json({error:error instanceof Error?error.message:'Invalid reviewer message'},400);}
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
  const publication = await macPackagePublicationPrincipal(c.req.raw,c.env);
  if(publication){
    if(publication.body.action==='package-publication-ready')return c.json({ready:true});
    return state(c,publication.scope,publication.body);
  }
  const scope=await pipelineRunnerScope(c.req.raw,c.env);
  if(!scope)return c.json({error:'Runner authentication required'},401);
  try { const text=await c.req.text();if(text.length>128000)throw Error('Runner payload too large');const body=JSON.parse(text);
    if(typeof body?.action==='string'&&body.action.startsWith('package-publication-'))return state(c,scope,parsePackagePublicationRequest(body));
    const featureFields:Record<string,string[]>={'feature-pending':['action','platform','nativeDeviceId'],'feature-claim':['action','deploymentId','deviceId','expectedRevision'],'feature-attempt':['action','deploymentId','deviceId','expectedRevision','lease','step'],'feature-observe':['action','deploymentId','deviceId','expectedRevision','lease','observation'],'feature-block':['action','deploymentId','deviceId','expectedRevision','lease','reason']};
    const hostFields:Record<string,string[]>={'host-feature-pending':['action','platform','nativeDeviceId'],'host-feature-claim':['action','deploymentId','deviceId','expectedRevision'],'host-feature-observe':['action','deploymentId','deviceId','expectedRevision','lease','observation'],'host-feature-block':['action','deploymentId','deviceId','expectedRevision','lease','reason']};
    const listenerFields:Record<string,string[]>={'listener-prepare':['action','jobId','lease','planDigest','oldPid','listenerKind','profile','initialCommandListener'],'listener-attempt':['action','jobId','lease','ticket','planDigest','listenerKind'],'listener-status':['action','jobId','lease','ticket','planDigest','listenerKind'],'listener-ready':['action','jobId','ticket','planDigest','source','pid','birthDigest','listenerKind']};
    strictObject(body,(body?.action==='retention-inputs'?['action']:undefined)??(body?.action==='retention-candidates'?['action','scope']:body?.action==='retention-authorize'?['action','jobId','expectedUpdatedAt','scope']:undefined)??(body?.action==='claim'?['action','platform','nativeDeviceId']:undefined)??(body?.action==='claim-build'?['action','jobId','platform','listenerCapability','listenerSource']:undefined)??(body?.action==='cd-cursor'?['action']:body?.action==='cd-report'?['action','baseSha','headSha','checkedAt','paths','truncated']:undefined)??hostFields[body?.action]??listenerFields[body?.action]??featureFields[body?.action]??['action','jobId','platform','lease','success','error','results','build','source','observations','reconciliation','maintenance','maintenanceCapacity','completions','resourceReceipt','hostControllerReceipts','listenerHandoffInspection']);return state(c,scope,body); }
  catch{return c.json({error:'Invalid runner payload'},400);}
});
