#!/usr/bin/env node
'use strict';
// Original-owner isolated migration rehearsal. Refuses a live destination.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {parseArgs}=require('node:util'),{DatabaseSync}=require('node:sqlite'),{createHash,randomBytes}=require('node:crypto');
const {runtime,stop}=require('./migration-runtime.cjs');
let phase='preflight';
const hash=value=>createHash('sha256').update(value).digest('hex');
const canonical=value=>JSON.stringify(value,(_key,item)=>item&&typeof item==='object'&&!Array.isArray(item)?Object.fromEntries(Object.entries(item).sort(([a],[b])=>a<b?-1:a>b?1:0)):item);
function directory(p){const s=fs.lstatSync(p);if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==process.getuid()||fs.realpathSync(p)!==p)throw Error('original_owner_required');}
function replaceOnce(source,needle,replacement){if(source.split(needle).length!==2)throw Error('pinned_adapter_anchor_changed');return source.replace(needle,replacement);}
async function main(){
 process.umask(0o077);const {values}=parseArgs({options:{tools:{type:'string'},snapshot:{type:'string'},out:{type:'string'}}});
 const root=path.join(os.homedir(),'.aglit-ai/staging/migration-efto127');directory(root);
 for(const p of [values.tools,values.snapshot]){if(!p||path.dirname(p)!==root)throw Error('private_original_source_required');directory(p);}
 const out=values.out;if(!out||path.dirname(out)!==root||fs.existsSync(out))throw Error('new_isolated_output_required');
 const report=JSON.parse(fs.readFileSync(path.join(values.snapshot,'snapshot.json'),'utf8'));if(report.purpose!=='r2-source-projection'||report.archivedObjects<1||report.archivedObjects>1000000)throw Error('qualified_projection_required');
 const archive=new DatabaseSync(path.join(values.snapshot,'archive.sqlite'),{readOnly:true}),digest=createHash('sha256');let count=0;
 for(const row of archive.prepare('SELECT * FROM objects ORDER BY key').iterate()){digest.update(JSON.stringify([row.key,row.version,row.size,row.etag,row.uploaded,row.http_metadata,row.custom_metadata,row.checksums,row.storage_class,row.payload_sha256])+'\n');count++;}
 if(count!==report.archivedObjects||digest.digest('hex')!==report.logicalSha256)throw Error('archive_integrity_failed');
 fs.mkdirSync(out,{mode:0o700});const token=randomBytes(32).toString('hex'),run=randomBytes(16).toString('hex'),files=[];let instance;
 try{
  phase='adapter';const base=path.join(values.tools,'node_modules/open-orange/dist'),runnerPath=path.join(base,'runtime/runner.js'),binPath=path.join(base,'bin.js');
  let runner=fs.readFileSync(runnerPath,'utf8'),bin=fs.readFileSync(binPath,'utf8');
  if(hash(runner)!=='86e06a0ddf89535dee44ff1eeb5c092b1901ba301789286ac5080b63aba5c194'||hash(bin)!=='ce284b4f65601c21731d822eca9065b96a862004111d8018a5300e2a30b927db')throw Error('pinned_runtime_required');
  const adapterMethod=`
  async __aglitImport(request) {
    if(request.headers.get("authorization")!==${JSON.stringify('Bearer '+token)})return new Response(null,{status:401});
    const body=await request.json();
    if(JSON.stringify(body).length>8*1024*1024||body.run!==${JSON.stringify(run)}||!Number.isSafeInteger(body.batch)||body.batch<0||!Array.isArray(body.rows)||body.rows.length<1||body.rows.length>1000)throw Error("invalid_import_batch");
    const input=new TextEncoder().encode(JSON.stringify(body.rows));
    const batchHash=[...new Uint8Array(await crypto.subtle.digest("SHA-256",input))].map(v=>v.toString(16).padStart(2,"0")).join("");
    if(batchHash!==body.digest)throw Error("batch_integrity_failed");
    const prepared=[];
    for(const row of body.rows){
      if(!Array.isArray(row)||row.length!==12)throw Error("invalid_object");
      const [key,version,size,etag,uploaded,http,custom,checksums,storage,blob,payloadHash,base64]=row;
      if(typeof key!=="string"||key.length>1024||typeof version!=="string"||!Number.isSafeInteger(size)||size<0||size>4*1024*1024||!Number.isSafeInteger(uploaded)||typeof etag!=="string"||storage!=="Standard"||typeof blob!=="string"||!/^[a-f0-9]{64}$/.test(payloadHash)||typeof base64!=="string")throw Error("invalid_object_metadata");
      for(const value of [http,custom,checksums]){if(typeof value!=="string"||typeof JSON.parse(value)!=="object"||JSON.parse(value)===null)throw Error("invalid_metadata");}
      const bytes=Uint8Array.from(atob(base64),c=>c.charCodeAt(0));
      if(bytes.length!==size)throw Error("payload_length_mismatch");
      const actual=[...new Uint8Array(await crypto.subtle.digest("SHA-256",bytes))].map(v=>v.toString(16).padStart(2,"0")).join("");
      if(actual!==payloadHash)throw Error("payload_integrity_failed");prepared.push({row,bytes});
    }
    return this.#transaction(()=>{
      const sql=this.#sql();sql.exec("CREATE TABLE IF NOT EXISTS __aglit_import (run TEXT PRIMARY KEY,next INTEGER NOT NULL,digest TEXT NOT NULL,last_key TEXT NOT NULL)");
      const receipt=sql.exec("SELECT * FROM __aglit_import WHERE run=?",body.run).toArray()[0];
      if(receipt&&receipt.next===body.batch+1&&receipt.digest===body.digest)return Response.json({next:receipt.next,replayed:true});
      if((receipt?.next??0)!==body.batch)throw Error("batch_order_mismatch");
      if(!receipt&&sql.exec("SELECT COUNT(*) AS n FROM objects").toArray()[0].n!==0)throw Error("empty_destination_required");
      let last=receipt?.last_key;
      for(const {row,bytes} of prepared){
        const [key,version,size,etag,uploaded,http,custom,checksums,storage,blob]=row;
        if(last!==undefined&&key<=last)throw Error("ordered_objects_required");
        sql.exec("INSERT INTO objects (key,version,size,etag,uploaded,http_metadata,custom_metadata,checksums,storage_class,blob_id,multipart_upload_id) VALUES (?,?,?,?,?,?,?,?,?,?,NULL)",key,version,size,etag,uploaded,http,custom,checksums,storage,blob);
        for(let offset=0;offset<bytes.length;offset+=524288)sql.exec("INSERT INTO blob_chunks (blob_id,idx,bytes) VALUES (?,?,?)",blob,offset/524288,bytes.slice(offset,offset+524288));
        last=key;
      }
      sql.exec("INSERT OR REPLACE INTO __aglit_import VALUES (?,?,?,?)",body.run,body.batch+1,body.digest,last);
      return Response.json({next:body.batch+1,objects:prepared.length});
    });
  }
`;
  const start=runner.indexOf('var R2BucketObject = class {'),end=runner.indexOf('  async #putChunk(',start);if(start<0||end<0)throw Error('pinned_class_required');
  const part=runner.slice(start,end),patched=replaceOnce(part,'  async fetch(request) {',adapterMethod+'  async fetch(request) {\n    if(new URL(request.url).pathname==="/__aglit_import"&&request.method==="POST")return this.__aglitImport(request);');
  runner=runner.slice(0,start)+patched+runner.slice(end);
  runner=replaceOnce(runner,'var R2ActorBackend = class {','var R2ActorBackend = class {\n  __aglitImport(body,token){return this.#fetcher.fetch("http://r2/__aglit_import",{method:"POST",headers:{"authorization":"Bearer "+token,"content-type":"application/json"},body:JSON.stringify(body)});}');
  runner=replaceOnce(runner,'var R2Bucket = class {','var R2Bucket = class {\n  __aglitImport(body,token){return this.#backend.__aglitImport(body,token);}');
  const runnerName='runner-aglit-import-'+run+'.js',adapterRunner=path.join(base,'runtime',runnerName),adapterBin=path.join(base,'bin-aglit-import-'+run+'.js');
  bin=replaceOnce(bin,'new URL("./runtime/runner.js", import.meta.url)','new URL("./runtime/'+runnerName+'", import.meta.url)');
  for(const [file,content] of [[adapterRunner,runner],[adapterBin,bin]]){fs.writeFileSync(file,content,{flag:'wx',mode:0o600});files.push(file);}
  const worker=`import {createHash} from 'node:crypto';\nexport default {async fetch(request,env){if(request.headers.get('authorization')!=='Bearer '+env.MIGRATION_TOKEN)return new Response(null,{status:401});const u=new URL(request.url);if(u.pathname==='/health')return Response.json({ok:true});if(u.pathname==='/import'&&request.method==='POST')return env.ARCHIVE.__aglitImport(await request.json(),env.MIGRATION_TOKEN);if(u.pathname==='/list'){const result=await env.ARCHIVE.list({limit:1000,cursor:u.searchParams.get('cursor')||undefined,include:['httpMetadata','customMetadata']});return Response.json(result);}if(u.pathname==='/verify'&&request.method==='POST'){const keys=await request.json();if(!Array.isArray(keys)||keys.length>1000)return new Response(null,{status:400});const results=[];for(let i=0;i<keys.length;i+=16)results.push(...await Promise.all(keys.slice(i,i+16).map(async key=>{const object=await env.ARCHIVE.get(key);if(!object)throw Error('missing_object');const bytes=new Uint8Array(await object.arrayBuffer());return {sha256:createHash('sha256').update(bytes).digest('hex'),size:bytes.length};})));return Response.json(results);}if(u.pathname==='/get'){const object=await env.ARCHIVE.get(u.searchParams.get('key'));if(!object)return new Response(null,{status:404});const bytes=new Uint8Array(await object.arrayBuffer());return Response.json({sha256:createHash('sha256').update(bytes).digest('hex'),size:bytes.length});}return new Response(null,{status:404});}};`;
  fs.writeFileSync(path.join(out,'worker.mjs'),worker,{flag:'wx',mode:0o600});const config=path.join(out,'worker.json');files.push(config);fs.writeFileSync(config,JSON.stringify({name:'aglit-enterprise-server',main:'worker.mjs',no_bundle:true,compatibility_date:'2026-07-21',compatibility_flags:['nodejs_compat'],vars:{MIGRATION_TOKEN:token},r2_buckets:[{binding:'ARCHIVE',bucket_name:report.bucket}]}),{flag:'wx',mode:0o600});
  phase='engine-start';instance=await runtime(values.tools,out,token);let workerRuntime=await instance.worker(config,adapterBin,'import-worker');
  async function call(url,options={}){const response=await fetch(url,{...options,headers:{authorization:'Bearer '+token,'content-type':'application/json'},signal:AbortSignal.timeout(120000)});if(!response.ok)throw Error('request_failed_'+response.status);return response.json();}
  phase='import';let batch=0,rows=[],imported=0;
  async function flush(){if(!rows.length)return;const body={run,batch,digest:hash(JSON.stringify(rows)),rows};const receipt=await call(workerRuntime.url+'/import',{method:'POST',body:JSON.stringify(body)});if(receipt.next!==batch+1)throw Error('import_receipt_mismatch');imported+=rows.length;batch++;rows=[];if(imported%100000===0)console.error('Imported '+imported+' objects.');}
  for(const row of archive.prepare('SELECT * FROM objects ORDER BY key').iterate()){
    const payload=Buffer.concat(archive.prepare('SELECT bytes FROM blob_chunks WHERE blob_id=? ORDER BY idx').all(row.blob_id).map(r=>Buffer.from(r.bytes)));if(payload.length!==row.size||hash(payload)!==row.payload_sha256)throw Error('archive_payload_failed');
    if(row.size>4*1024*1024)throw Error('bounded_adapter_object_required');
    rows.push([row.key,row.version,row.size,row.etag,row.uploaded,row.http_metadata,row.custom_metadata,row.checksums,row.storage_class,row.blob_id,row.payload_sha256,payload.toString('base64')]);if(rows.length>=1000||JSON.stringify(rows).length>4*1024*1024)await flush();
  }await flush();await stop(workerRuntime.child);
  // Remove the adapter before normal API qualification against the same engine.
  for(const file of [adapterRunner,adapterBin]){fs.unlinkSync(file);files.splice(files.indexOf(file),1);}
  phase='unmodified-runtime';workerRuntime=await instance.worker(config,binPath,'normal-worker');
  const expected=archive.prepare('SELECT * FROM objects ORDER BY key').iterate();let seen=0,cursor,done=false,expectedRow=expected.next();
  do{
    const url=new URL('/list',workerRuntime.url);if(cursor)url.searchParams.set('cursor',cursor);const page=await call(url);const payloads=await call(workerRuntime.url+'/verify',{method:'POST',body:JSON.stringify(page.objects.map(o=>o.key))});let payloadIndex=0;
    for(const actual of page.objects){if(expectedRow.done)throw Error('extra_destination_object');const wanted=expectedRow.value;
      const fields=[actual.key,actual.version,actual.size,actual.etag,new Date(actual.uploaded).getTime(),actual.httpMetadata??{},actual.customMetadata??{},actual.storageClass,actual.checksums??{}];
      const original=[wanted.key,wanted.version,wanted.size,wanted.etag,wanted.uploaded,JSON.parse(wanted.http_metadata),JSON.parse(wanted.custom_metadata),wanted.storage_class,{...JSON.parse(wanted.checksums),...(/^[a-f0-9]{32}$/.test(wanted.etag)?{md5:wanted.etag}:{})}];
      if(canonical(fields)!==canonical(original))throw Error('normal_metadata_equivalence_failed');
      // Every object body is read through the unmodified R2 API.
      const payload=payloads[payloadIndex++];if(payload.sha256!==wanted.payload_sha256||payload.size!==wanted.size)throw Error('normal_payload_equivalence_failed');
      seen++;expectedRow=expected.next();
    }fs.writeFileSync(path.join(out,'progress.json'),JSON.stringify({phase:'normal-runtime-readback',objectsVerified:seen,total:report.archivedObjects}),{mode:0o600});if(seen%100000===0)console.error('Verified '+seen+' object payloads.');if(page.truncated&&(!page.cursor||page.cursor===cursor))throw Error('invalid_list_cursor');cursor=page.cursor;done=!page.truncated;
  }while(!done);
  if(!expectedRow.done||seen!==report.archivedObjects)throw Error('destination_count_mismatch');
  const receipt={version:1,purpose:'r2-restore-qualification',liveCutover:false,completeSourceProjection:report.complete,objectsRestored:seen,originalMetadataPreserved:true,allPayloadsVerified:true,unmodifiedRuntimeVerified:true,logicalSha256:report.logicalSha256};
  fs.writeFileSync(path.join(out,'qualification.json'),JSON.stringify(receipt,null,2),{flag:'wx',mode:0o600});console.log(JSON.stringify(receipt));
 }finally{if(instance)await instance.close();archive.close();for(const file of files.reverse())if(fs.existsSync(file))fs.unlinkSync(file);}
}
if(require.main===module)main().catch(error=>{console.error('Isolated R2 restore failed at '+phase+' ('+(error.code||error.message||'qualification_failed')+'). Live source is unchanged.');process.exitCode=1;});
module.exports={main};
