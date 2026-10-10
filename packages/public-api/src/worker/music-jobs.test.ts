import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { generateKeyPairSync, sign, createHash, randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { MusicJobState } from './music-job-state';
import { parseMusicInput } from './music-input';
import { authenticateMusicRequest } from './music-worker';

function fixture() {
  const db = new DatabaseSync(':memory:'); const objects = new Map<string,Uint8Array>(); const meta = new Map();
  const ctx = {id:{toString:()=>randomUUID()},blockConcurrencyWhile:(fn:any)=>fn(),storage:{sql:{exec:(q:string,...args:any[])=>{
    const statement=db.prepare(q); return {toArray:()=>statement.columns().length ? statement.all(...args) : (statement.run(...args),[])};
  }},get:async(k:string)=>meta.get(k),put:async(k:string,v:any)=>{meta.set(k,v);},getAlarm:async()=>null,setAlarm:async()=>{}}};
  // Constructor DDL has immediate effects in Workers, so execute non-result SQL eagerly.
  ctx.storage.sql.exec = (q:string,...args:any[])=>{ const st=db.prepare(q);if(!st.columns().length){st.run(...args);return {toArray:()=>[]};} const result=st.all(...args); return {toArray:()=>result} as any; };
  let objectId=randomUUID();ctx.id.toString=()=>objectId;
  const state=new MusicJobState(ctx as any,{AGLIT_ARTIFACTS:{put:async(k:string,v:any)=>objects.set(k,v),get:async(k:string)=>objects.has(k)?{arrayBuffer:async()=>objects.get(k)!.buffer}:null,delete:async(k:string)=>objects.delete(k)} as any});
  const call=async(input:any,worker=false,nonce?:string)=>{const r=await state.fetch(new Request('https://private/',{method:'POST',body:JSON.stringify({input,worker,nonce})}));return {status:r.status,data:await r.json() as any};};
  return {call,db,close:()=>db.close()};
}

test('unknown inputs and invalid bounds are rejected before work',()=>{
  assert.equal(parseMusicInput({action:'capabilities',device_id:'other'},false),null);
  assert.equal(parseMusicInput({action:'replace_lyrics',asset_id:'a',idempotency_key:'k',original_text:'a',replacement_text:'b',start_seconds:5,end_seconds:4},false),null);
  assert.equal(parseMusicInput({action:'claim'},false),null);
  assert.ok(parseMusicInput({action:'claim'},true));
  assert.equal(parseMusicInput({action:'claim_generation'},false),null);
  assert.equal(parseMusicInput({action:'generate_song',prompt:'folk',idempotency_key:'k'},false),null);
  assert.ok(parseMusicInput({action:'generate_song',prompt:'folk',lyrics:'[Verse]\nMorning light',idempotency_key:'k',seed:42,max_tokens:512},false));
});

test('owner-scoped assets, idempotency, cancellation, replay and lease fencing',async()=>{
  const f=fixture(), other=fixture();try {
    const imported=await f.call({action:'import_audio',audio_base64:Buffer.concat([Buffer.from('RIFF'),Buffer.alloc(4),Buffer.from('WAVE'),Buffer.alloc(88)]).toString('base64')});
    const input={action:'separate',asset_id:imported.data.asset_id,idempotency_key:'unique'};
    const first=await f.call(input),same=await f.call(input);assert.equal(first.data.job_id,same.data.job_id);
    assert.equal((await f.call({...input,action:'transcribe_lyrics'})).status,409);
    assert.equal((await other.call({action:'get_asset',asset_id:input.asset_id})).status,404);
    assert.equal((await other.call({action:'get_job',job_id:first.data.job_id})).status,404);
    const claim=await f.call({action:'claim'},true);assert.equal(claim.data.job.job_id,first.data.job_id);
    assert.equal((await f.call({action:'claim'},true)).data.job,null);
    const scope={job_id:first.data.job_id,lease_token:claim.data.lease_token};
    assert.equal((await f.call({action:'heartbeat',...scope},true,'same-nonce')).status,200);
    assert.equal((await f.call({action:'heartbeat',...scope},true,'same-nonce')).status,409);
    assert.equal((await f.call({action:'get_asset',...scope,asset_id:'another'},true)).status,404);
    assert.equal((await f.call({action:'complete',...scope,result:{asset_ids:['unowned']}},true)).status,400);
    await f.call({action:'cancel_job',job_id:scope.job_id});
    assert.equal((await f.call({action:'heartbeat',...scope},true)).status,409);
    assert.equal((await f.call({action:'complete',...scope,result:{asset_ids:[]}},true)).status,409);
    assert.equal((await f.call({action:'get_job',job_id:scope.job_id})).data.status,'cancelled');
  } finally {f.close();other.close();}
});

test('expired attempts fail without automatic duplicate execution; queue index is used',async()=>{
  const f=fixture();try {
    const imported=await f.call({action:'import_audio',audio_base64:Buffer.concat([Buffer.from('RIFF'),Buffer.alloc(4),Buffer.from('WAVE'),Buffer.alloc(88)]).toString('base64')});
    const job=await f.call({action:'transcribe_lyrics',asset_id:imported.data.asset_id,idempotency_key:'k'});
    await f.call({action:'claim'},true);f.db.prepare('UPDATE jobs SET lease_until=0').run();
    assert.equal((await f.call({action:'claim'},true)).data.job,null);
    assert.equal((await f.call({action:'get_job',job_id:job.data.job_id})).data.status,'failed');
    assert.match(JSON.stringify(f.db.prepare('EXPLAIN QUERY PLAN SELECT * FROM jobs WHERE status=? ORDER BY created LIMIT 1').all('queued')),/music_queue/);
  } finally {f.close();}
});

test('dedicated worker key authenticates only its exact signed protocol, never claimed device IDs',async()=>{
  const keys=generateKeyPairSync('rsa',{modulusLength:2048});const pub=keys.publicKey.export({type:'spki',format:'pem'}).toString();
  const app=new Hono();app.post('*',async c=>{const a=await authenticateMusicRequest(c);return a instanceof Response?a:c.json(a||{denied:true},a?200:401);});
  const path='/api/users/me/music/worker',body=JSON.stringify({action:'claim'});const timestamp=new Date().toISOString(),nonce=randomUUID(),hash=createHash('sha256').update(body).digest('hex');
  const canonical=`method=POST\npath=${path}\ntimestamp=${timestamp}\nnonce=${nonce}\ndeviceId=allen-rtx-music\nbodySha256=${hash}`;
  const headers:any={'content-type':'application/json','x-aglit-device-id':'allen-rtx-music','x-aglit-request-timestamp':timestamp,'x-aglit-request-nonce':nonce,'x-aglit-signed-path':path,'x-aglit-body-sha256':hash,'x-aglit-request-signature':sign('RSA-SHA256',Buffer.from(canonical),keys.privateKey).toString('base64url')};
  const env={MUSIC_WORKER_PUBLIC_KEY:pub,MUSIC_WORKER_OWNER_ID:'owner',MUSIC_ENABLED_DEVICE_ID:'joe'};
  assert.equal((await app.request(path,{method:'POST',body,headers},env)).status,200);
  assert.equal((await app.request(path,{method:'POST',body,headers:{...headers,'x-aglit-device-id':'joe'}},env)).status,401);
  assert.equal((await app.request(path,{method:'POST',body:JSON.stringify({action:'claim',owner_id:'victim'}),headers},env)).status,401);
  assert.equal((await app.request(path,{method:'POST',body},env)).status,401);
});
