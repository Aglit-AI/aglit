import type { Context, Next } from 'hono';
import { timingSafeEqual } from 'node:crypto';
import type { KVNamespace } from '@cloudflare/workers-types';
import { packageCdRunner, packageCdRunnerToken, parsePackageCdRunnerReport } from '../../../pipeline-app/src/package-cd-report.cjs';

export const packageCdRunnerPrefix = '/api/pipeline/package-cd/runners/';
/** Installed only in the consolidated pre-dispatch boundary, before all handlers/fallbacks. */
export async function authorizePackageCdRunner(c: Context, next: Next) {
  const url=new URL(c.req.url), root=packageCdRunnerPrefix+packageCdRunner.id;
  if(url.origin!==packageCdRunner.origin||!(c.req.method==='POST'&&[root+'/report',root+'/execution',root+'/logs'].includes(url.pathname)||c.req.method==='GET'&&(url.pathname===root+'/gates'||url.pathname===root+'/recovery'))) return c.json({error:'Queue credential scope denied'},401);
  const authorization=c.req.header('Authorization') || '';
  if(!authorization.startsWith('Bearer ')||!packageCdRunnerToken.test(authorization.slice(7))) return c.json({error:'Queue credential required'},401);
  const kv=(c.env as {SCOPED_REMOTE_DEVICES?:KVNamespace}).SCOPED_REMOTE_DEVICES;
  if(!kv)return c.json({error:'Queue credential storage unavailable'},503);
  let record:{version:number;sha256:string};
  try {
    const text=await kv.get(packageCdRunner.credentialKey);
    if(text===null)return c.json({error:'Queue credential required'},401);
    if(text.length>256)throw Error('Invalid credential record');
    record=JSON.parse(text);
    if(!record||Array.isArray(record)||Object.keys(record).length!==2||record.version!==1||typeof record.sha256!=='string'||!/^[a-f0-9]{64}$/.test(record.sha256)||Object.keys(record).some(key=>!['version','sha256'].includes(key)))throw Error('Invalid credential record');
  } catch {return c.json({error:'Queue credential storage unavailable'},503);}
  const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(authorization.slice(7))));
  const expected=Uint8Array.from({length:32},(_,i)=>Number.parseInt(record.sha256.slice(i*2,i*2+2),16));
  if(!timingSafeEqual(digest,expected))return c.json({error:'Queue credential required'},401);
  c.set('packageCdRunner',packageCdRunner);
  return next();
}
/** Bound streaming bytes, including requests without a truthful Content-Length. */
export async function readPackageCdRunnerJson<T>(request: Request, parse: (text: string) => T): Promise<T> {
  if(!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers.get('content-type')||''))throw Error('Invalid report');
  if(Number(request.headers.get('content-length'))>65536)throw RangeError('Too large');
  const reader=request.body?.getReader();
  if(!reader)throw Error('Missing report');
  const chunks:Uint8Array[]= [];let bytes=0;
  try {
    for(;;){const value=await reader.read();if(value.done)break;bytes+=value.value.byteLength;if(bytes>65536)throw RangeError('Too large');chunks.push(value.value);}
  } finally {await reader.cancel();reader.releaseLock();}
  const body=new Uint8Array(bytes);let offset=0;
  for(const chunk of chunks){body.set(chunk,offset);offset+=chunk.byteLength;}
  return parse(new TextDecoder('utf-8',{fatal:true}).decode(body));
}

export async function readPackageCdRunnerReport(request: Request) {
  return readPackageCdRunnerJson(request, parsePackageCdRunnerReport);
}
