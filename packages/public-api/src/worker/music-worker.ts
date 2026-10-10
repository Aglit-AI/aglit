import { Hono } from 'hono';
import type { Context } from 'hono';
import type { DurableObjectNamespace } from '@cloudflare/workers-types';
import { createHash } from 'node:crypto';
import { verifyThirdPartyDeviceRequest } from './third-party-api/device-signature-auth';
import { parseMusicInput } from './music-input';

export type MusicEnv = {
  MUSIC_JOBS?: DurableObjectNamespace;
  MUSIC_WORKER_PUBLIC_KEY?: string;
  MUSIC_WORKER_OWNER_ID?: string;
  MUSIC_ENABLED_DEVICE_ID?: string;
  ENVIRONMENT?: string;
};
export type MusicPrincipal = { ownerId: string; worker: boolean; nonce?: string };
const PATH = '/api/users/me/music';
async function readBounded(request: Request): Promise<string> {
  const reader = request.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = []; let size = 0;
  try {
    for (;;) { const {value,done} = await reader.read(); if (done) break; size += value.byteLength;
      if (size > 42 * 1024 * 1024) { await reader.cancel(); throw new Error('Request too large'); } chunks.push(value); }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size); let offset = 0; for (const c of chunks) {bytes.set(c,offset);offset+=c.length;}
  return new TextDecoder('utf-8',{fatal:true}).decode(bytes);
}
/** Called only by the consolidated authentication boundary, before route dispatch. */
export async function authenticateMusicRequest(c: Context): Promise<Response | MusicPrincipal | null> {
  const url = new URL(c.req.url); const worker = url.pathname === PATH + '/worker';
  if (c.req.method !== 'POST' || (!worker && url.pathname !== PATH)) return null;
  if (!worker && !c.req.header('x-aglit-request-signature')) return null;
  const env = c.env as MusicEnv;
  if (!env.MUSIC_WORKER_OWNER_ID || !env.MUSIC_ENABLED_DEVICE_ID) return c.json({error:'Music is not configured'},503);
  let raw: string;
  try { raw = await readBounded(c.req.raw); } catch { return c.json({error:'Invalid or oversized body'},413); }
  const auth = await verifyThirdPartyDeviceRequest({ request:c.req.raw, bodySha256:createHash('sha256').update(raw).digest('hex'), expectedPath:url.pathname+url.search, env,
    ...(worker ? {trustedPublicKeys:new Map(env.MUSIC_WORKER_PUBLIC_KEY ? [['allen-rtx-music',env.MUSIC_WORKER_PUBLIC_KEY]] : [])} : {}) });
  if (!auth.ok) return c.json({error:auth.code},auth.status as 401);
  if (!worker && (auth.deviceId !== env.MUSIC_ENABLED_DEVICE_ID || auth.ownerUserId !== env.MUSIC_WORKER_OWNER_ID)) return c.json({error:'Music device scope denied'},403);
  let input: unknown; try { input=JSON.parse(raw); } catch { return c.json({error:'Invalid JSON'},400); }
  if (!parseMusicInput(input,worker)) return c.json({error:'Unknown or invalid music input'},400);
  c.set('musicInput',input);
  return {ownerId:env.MUSIC_WORKER_OWNER_ID,worker,nonce:c.req.header('x-aglit-request-nonce')};
}
export function createMusicWorker() {
  const app = new Hono();
  const handler = async (c: Context) => {
    const env = c.env as MusicEnv;
    const isWorker = new URL(c.req.url).pathname.endsWith('/worker');
    let principal = c.get('musicPrincipal') as MusicPrincipal | undefined;
    if (!principal) {
      const user = c.get('authenticatedUser') as {id?:string} | undefined;
      if (isWorker || !user?.id || user.id !== env.MUSIC_WORKER_OWNER_ID) return c.json({error:'Forbidden'},403);
      principal = {ownerId:user.id,worker:false};
    }
    if (principal.worker !== isWorker) return c.json({error:'Forbidden'},403);
    let body = c.get('musicInput');
    if (!body) { try { body=JSON.parse(await readBounded(c.req.raw)); } catch {return c.json({error:'Invalid or oversized body'},400);} }
    const input = parseMusicInput(body,isWorker);
    if (!input) return c.json({error:'Unknown or invalid music input'},400);
    if (!env.MUSIC_JOBS) return c.json({error:'Music queue unavailable'},503);
    c.header('Cache-Control','private, no-store');
    const response=await env.MUSIC_JOBS.get(env.MUSIC_JOBS.idFromName(principal.ownerId)).fetch('https://music.internal/',{method:'POST',body:JSON.stringify({input,worker:isWorker,nonce:principal.nonce})});
    return new Response(response.body as unknown as BodyInit,{status:response.status,headers:{'content-type':'application/json','cache-control':'private, no-store'}});
  };
  app.post('/me/music',handler); app.post('/me/music/worker',handler);
  return app;
}
