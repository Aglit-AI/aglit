#!/usr/bin/env node
'use strict';
// Original-owner isolated migration rehearsal. Refuses a live destination.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {parseArgs}=require('node:util'),{DatabaseSync}=require('node:sqlite'),{createHash,randomBytes}=require('node:crypto');
const {runtime,stop}=require('./migration-runtime.cjs');
const {planR2Delta}=require('./r2-snapshot-delta.cjs');
let phase='preflight';
const hash=value=>createHash('sha256').update(value).digest('hex');
const canonical=value=>JSON.stringify(value,(_key,item)=>item&&typeof item==='object'&&!Array.isArray(item)?Object.fromEntries(Object.entries(item).sort(([a],[b])=>a<b?-1:a>b?1:0)):item);
function directory(p){const s=fs.lstatSync(p);if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==process.getuid()||fs.realpathSync(p)!==p)throw Error('original_owner_required');}
function replaceOnce(source,needle,replacement){if(source.split(needle).length!==2)throw Error('pinned_adapter_anchor_changed');return source.replace(needle,replacement);}
async function main(){
 process.umask(0o077);const {values}=parseArgs({options:{tools:{type:'string'},snapshot:{type:'string'},updated:{type:'string'},seed:{type:'string'},'seed-snapshot':{type:'string'},'check-delta-only':{type:'boolean'},'seal-verified-depot':{type:'boolean'},out:{type:'string'}}});
 const deltaOnly=values['check-delta-only']===true;
 if(deltaOnly&&(!values.seed||!values['seed-snapshot']||!values.updated))throw Error('delta_check_requires_verified_seed_and_update');
 if(deltaOnly&&values['seal-verified-depot'])throw Error('cannot_seal_delta_rehearsal');
 const digestDepot=values['seal-verified-depot']?require('./r2-depot-integrity.cjs').digestDepot:null;
 const root=path.join(os.homedir(),'.aglit-ai/staging/migration-efto127');directory(root);
 for(const p of [values.tools,values.snapshot,...[values.updated,values.seed,values['seed-snapshot']].filter(p=>p!==undefined)]){if(!p||path.dirname(p)!==root)throw Error('private_original_source_required');directory(p);}
 const out=values.out;if(!out||path.dirname(out)!==root||fs.existsSync(out))throw Error('new_isolated_output_required');
 const report=JSON.parse(fs.readFileSync(path.join(values.snapshot,'snapshot.json'),'utf8'));if(report.purpose!=='r2-source-projection'||report.thin||report.archivedObjects<1||report.archivedObjects>1000000)throw Error('qualified_projection_required');
 const archive=new DatabaseSync(path.join(values.snapshot,'archive.sqlite'),{readOnly:true}),digest=createHash('sha256');let count=0;
 for(const row of archive.prepare('SELECT * FROM objects ORDER BY key').iterate()){digest.update(JSON.stringify([row.key,row.version,row.size,row.etag,row.uploaded,row.http_metadata,row.custom_metadata,row.checksums,row.storage_class,row.payload_sha256])+'\n');count++;}
 if(count!==report.archivedObjects||digest.digest('hex')!==report.logicalSha256)throw Error('archive_integrity_failed');
 let seedReport=report,seedArchive=archive;
 if(values['seed-snapshot']){
  if(!values.seed||!values.updated)throw Error('seed_snapshot_requires_qualified_seed_and_update');
  seedReport=JSON.parse(fs.readFileSync(path.join(values['seed-snapshot'],'snapshot.json'),'utf8'));
  if(seedReport.thin!==true||seedReport.baseLogicalSha256!==report.logicalSha256||seedReport.binding!==report.binding||seedReport.bucket!==report.bucket)throw Error('verified_seed_projection_base_required');
 }
 if(values.seed){
  if(!values.updated)throw Error('seed_requires_updated_snapshot');
  const qualified=JSON.parse(fs.readFileSync(path.join(values.seed,'qualification.json'),'utf8'));
  if(qualified.purpose!=='r2-restore-qualification'||qualified.liveCutover!==false||qualified.unmodifiedRuntimeVerified!==true||qualified.allPayloadsVerified!==true||qualified.originalMetadataPreserved!==true||qualified.objectsRestored!==seedReport.archivedObjects||qualified.logicalSha256!==seedReport.logicalSha256)throw Error('verified_seed_digest_required');
  directory(path.join(values.seed,'depot'));
 }
 if(values['seed-snapshot'])seedArchive=new DatabaseSync(path.join(values['seed-snapshot'],'archive.sqlite'),{readOnly:true});
 const finalReport=values.updated?JSON.parse(fs.readFileSync(path.join(values.updated,'snapshot.json'),'utf8')):report;
 const finalArchive=values.updated?new DatabaseSync(path.join(values.updated,'archive.sqlite'),{readOnly:true}):archive;
 fs.mkdirSync(out,{mode:0o700});const token=randomBytes(32).toString('hex'),run=randomBytes(16).toString('hex'),files=[];let instance;
 try{
  if(values.seed){
   phase='clone-verified-seed';
   const seed=path.join(values.seed,'depot'),space=fs.statfsSync(out);let files=0,bytes=0;
   function check(file){const stat=fs.lstatSync(file);if(stat.uid!==process.getuid()||(!stat.isDirectory()&&!stat.isFile())||(stat.mode&0o077))throw Error('private_seed_entry_required');if(stat.isDirectory())for(const name of fs.readdirSync(file))check(path.join(file,name));else{files++;bytes+=stat.size;if(files>100000||bytes>24*1024**3)throw Error('seed_copy_budget_exceeded');}}
   check(seed);
   if(space.bavail*space.bsize<bytes+12*1024**3)throw Error('insufficient_seed_copy_space');
   fs.cpSync(seed,path.join(out,'depot'),{recursive:true,force:false,errorOnExist:true,mode:fs.constants.COPYFILE_FICLONE,filter:file=>{const stat=fs.lstatSync(file);if(stat.uid!==process.getuid()||(!stat.isDirectory()&&!stat.isFile())||(stat.mode&0o077))throw Error('private_seed_entry_required');return true;}});
  }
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
    const delta=body.delta===true,prepared=[];
    for(const entry of body.rows){
      const [operationKey,previous,row]=delta?entry:[entry[0],null,entry];
      if(typeof operationKey!=="string"||operationKey.length>1024||!(previous===null||typeof previous==="string"))throw Error("invalid_operation");
      if(delta&&row===null&&previous!==null){prepared.push({key:operationKey,previous,row});continue;}
      if(!Array.isArray(row)||row.length!==12)throw Error("invalid_object");
      const [key,version,size,etag,uploaded,http,custom,checksums,storage,blob,payloadHash,base64]=row;
      if(key!==operationKey)throw Error("operation_key_mismatch");
      if(typeof key!=="string"||key.length>1024||typeof version!=="string"||!Number.isSafeInteger(size)||size<0||size>4*1024*1024||!Number.isSafeInteger(uploaded)||typeof etag!=="string"||storage!=="Standard"||typeof blob!=="string"||!/^[a-f0-9]{64}$/.test(payloadHash)||typeof base64!=="string")throw Error("invalid_object_metadata");
      for(const value of [http,custom,checksums]){if(typeof value!=="string"||typeof JSON.parse(value)!=="object"||JSON.parse(value)===null)throw Error("invalid_metadata");}
      const bytes=Uint8Array.from(atob(base64),c=>c.charCodeAt(0));
      if(bytes.length!==size)throw Error("payload_length_mismatch");
      const actual=[...new Uint8Array(await crypto.subtle.digest("SHA-256",bytes))].map(v=>v.toString(16).padStart(2,"0")).join("");
      if(actual!==payloadHash)throw Error("payload_integrity_failed");prepared.push({row,bytes,key,previous});
    }
    return this.#transaction(()=>{
      const sql=this.#sql();sql.exec("CREATE TABLE IF NOT EXISTS __aglit_import (run TEXT PRIMARY KEY,next INTEGER NOT NULL,digest TEXT NOT NULL,last_key TEXT NOT NULL)");
      const runKey=body.run+(delta?":delta":"");
      const receipt=sql.exec("SELECT * FROM __aglit_import WHERE run=?",runKey).toArray()[0];
      if(receipt&&receipt.next===body.batch+1&&receipt.digest===body.digest)return Response.json({next:receipt.next,replayed:true});
      if((receipt?.next??0)!==body.batch)throw Error("batch_order_mismatch");
      if(!delta&&!receipt&&sql.exec("SELECT COUNT(*) AS n FROM objects").toArray()[0].n!==0)throw Error("empty_destination_required");
      if(delta&&!receipt&&!sql.exec("SELECT 1 FROM __aglit_import WHERE run=?",body.run).toArray().length){
        const seedCount=${values.seed?JSON.stringify(seedReport.archivedObjects):'null'};
        if(seedCount===null||sql.exec("SELECT COUNT(*) AS n FROM objects").toArray()[0].n!==seedCount)throw Error("base_import_required");
      }
      let last=receipt?.last_key;
      for(const {row,bytes,key:operationKey,previous} of prepared){
        if(last!==undefined&&!sql.exec("SELECT CAST(? AS BLOB)>CAST(? AS BLOB) AS ordered",operationKey,last).toArray()[0].ordered)throw Error("ordered_objects_required");
        last=operationKey;
        if(delta){
          const old=sql.exec("SELECT version,blob_id FROM objects WHERE key=?",operationKey).toArray()[0];
          if((old?.version??null)!==previous)throw Error("destination_version_mismatch");
          if(old){
            sql.exec("DELETE FROM objects WHERE key=?",operationKey);
            if(old.blob_id!==null)sql.exec("DELETE FROM blob_chunks WHERE blob_id=? AND NOT EXISTS(SELECT 1 FROM objects WHERE blob_id=?)",old.blob_id,old.blob_id);
          }
        }
        if(row===null)continue;
        const [key,version,size,etag,uploaded,http,custom,checksums,storage,blob]=row;
        sql.exec("INSERT INTO objects (key,version,size,etag,uploaded,http_metadata,custom_metadata,checksums,storage_class,blob_id,multipart_upload_id) VALUES (?,?,?,?,?,?,?,?,?,?,NULL)",key,version,size,etag,uploaded,http,custom,checksums,storage,blob);
        for(let offset=0;offset<bytes.length;offset+=524288)sql.exec("INSERT INTO blob_chunks (blob_id,idx,bytes) VALUES (?,?,?)",blob,offset/524288,bytes.slice(offset,offset+524288));
        last=key;
      }
      sql.exec("INSERT OR REPLACE INTO __aglit_import VALUES (?,?,?,?)",runKey,body.batch+1,body.digest,last);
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
  const worker=`import {createHash} from 'node:crypto';\nexport default {async fetch(request,env){if(request.headers.get('authorization')!=='Bearer '+env.MIGRATION_TOKEN)return new Response(null,{status:401});const u=new URL(request.url);if(u.pathname==='/health')return Response.json({ok:true});if(u.pathname==='/import'&&request.method==='POST')return env.ARCHIVE.__aglitImport(await request.json(),env.MIGRATION_TOKEN);if(u.pathname==='/list'){const result=await env.ARCHIVE.list({limit:1000,cursor:u.searchParams.get('cursor')||undefined,include:['httpMetadata','customMetadata']});return Response.json(result);}if(u.pathname==='/verify'&&request.method==='POST'){const keys=await request.json();if(!Array.isArray(keys)||keys.length>1000)return new Response(null,{status:400});const results=[];for(let i=0;i<keys.length;i+=16)results.push(...await Promise.all(keys.slice(i,i+16).map(async key=>{const object=await env.ARCHIVE.get(key);if(!object)throw Error('missing_object');const bytes=new Uint8Array(await object.arrayBuffer());return {sha256:createHash('sha256').update(bytes).digest('hex'),size:bytes.length};})));return Response.json(results);}if(u.pathname==='/get'){const object=await env.ARCHIVE.get(u.searchParams.get('key'));if(!object)return new Response(null,{status:404});const bytes=new Uint8Array(await object.arrayBuffer());return Response.json({object:{key:object.key,version:object.version,size:object.size,etag:object.etag,uploaded:object.uploaded,httpMetadata:object.httpMetadata,customMetadata:object.customMetadata,storageClass:object.storageClass,checksums:object.checksums},sha256:createHash('sha256').update(bytes).digest('hex'),size:bytes.length});}return new Response(null,{status:404});}};`;
  fs.writeFileSync(path.join(out,'worker.mjs'),worker,{flag:'wx',mode:0o600});const config=path.join(out,'worker.json');files.push(config);fs.writeFileSync(config,JSON.stringify({name:'aglit-enterprise-server',main:'worker.mjs',no_bundle:true,compatibility_date:'2026-07-21',compatibility_flags:['nodejs_compat'],vars:{MIGRATION_TOKEN:token},r2_buckets:[{binding:'ARCHIVE',bucket_name:report.bucket}]}),{flag:'wx',mode:0o600});
  phase='engine-start';instance=await runtime(values.tools,out,token);let workerRuntime=await instance.worker(config,adapterBin,'import-worker');
  async function call(url,options={},expectAbsent=false){
   // Synchronous snapshot validation can exceed a pooled loopback socket's idle timeout.
   const response=await fetch(url,{...options,headers:{authorization:'Bearer '+token,'content-type':'application/json',connection:'close'},signal:AbortSignal.timeout(120000)});
   if(expectAbsent){if(response.status!==404)throw Error('expected_destination_not_found_'+response.status);return;}
   if(!response.ok)throw Error('request_failed_'+response.status);
   return response.json();
  }
  phase='import';let batch=0,rows=[],imported=0,delta=false,deltaPuts=0,deltaDeletes=0;
  const changes=[];
  async function flush(){if(!rows.length)return;const body={run,batch,delta,digest:hash(JSON.stringify(rows)),rows};const receipt=await call(workerRuntime.url+'/import',{method:'POST',body:JSON.stringify(body)});if(receipt.next!==batch+1)throw Error('import_receipt_mismatch');imported+=rows.length;batch++;rows=[];if(imported%100000===0)console.error('Imported '+imported+' objects.');}
  const baseRow=archive.prepare('SELECT blob_id,size,payload_sha256 FROM objects WHERE key=?');
  function chunks(db,blob){return db.prepare('SELECT bytes FROM blob_chunks WHERE blob_id=? ORDER BY idx').all(blob);}
  function entry(db,row){
    let pieces=chunks(db,row.blob_id);
    // A newer thin snapshot can revert to the full baseline's payload, which
    // it deliberately does not copy. Recover it only by matching size and hash.
    if(!pieces.length&&row.size>0&&db===finalArchive&&finalReport.thin){
      const base=baseRow.get(row.key);
      if(base?.size===row.size&&base.payload_sha256===row.payload_sha256)pieces=chunks(archive,base.blob_id);
    }
    const payload=Buffer.concat(pieces.map(r=>Buffer.from(r.bytes)));if(payload.length!==row.size||hash(payload)!==row.payload_sha256)throw Error('archive_payload_failed');
    if(row.size>4*1024*1024)throw Error('bounded_adapter_object_required');
    return [row.key,row.version,row.size,row.etag,row.uploaded,row.http_metadata,row.custom_metadata,row.checksums,row.storage_class,row.blob_id,row.payload_sha256,payload.toString('base64')];
  }
  async function queue(row){rows.push(row);if(rows.length>=1000||JSON.stringify(rows).length>4*1024*1024)await flush();}
  if(!values.seed)for(const row of archive.prepare('SELECT * FROM objects ORDER BY key').iterate())await queue(entry(archive,row));
  await flush();
  if(values.updated){
    phase='delta';delta=true;batch=0;
    const lookup=finalArchive.prepare('SELECT * FROM objects WHERE key=?');
    for(const op of planR2Delta(seedArchive,seedReport,finalArchive,finalReport)){
      if(deltaOnly){if(changes.length>=10000)throw Error('delta_rehearsal_budget_exceeded');changes.push(op);}
      if(op.kind==='delete'){await queue([op.key,op.before.version,null]);deltaDeletes++;}
      else{await queue([op.key,op.before?.version??null,entry(finalArchive,lookup.get(op.key))]);deltaPuts++;}
    }
    await flush();
  }
  await stop(workerRuntime.child);
  // Remove the adapter before normal API qualification against the same engine.
  for(const file of [adapterRunner,adapterBin]){fs.unlinkSync(file);files.splice(files.indexOf(file),1);}
  phase='unmodified-runtime';workerRuntime=await instance.worker(config,binPath,'normal-worker');
  function verifyMetadata(actual,wanted){
    const fields=[actual.key,actual.version,actual.size,actual.etag,new Date(actual.uploaded).getTime(),actual.httpMetadata??{},actual.customMetadata??{},actual.storageClass,actual.checksums??{}];
    const original=[wanted.key,wanted.version,wanted.size,wanted.etag,wanted.uploaded,JSON.parse(wanted.http_metadata),JSON.parse(wanted.custom_metadata),wanted.storage_class,{...JSON.parse(wanted.checksums),...(/^[a-f0-9]{32}$/.test(wanted.etag)?{md5:wanted.etag}:{})}];
    if(canonical(fields)!==canonical(original))throw Error('normal_metadata_equivalence_failed');
  }
  function verifyPayload(payload,wanted){
    if(payload?.sha256!==wanted.payload_sha256||payload?.size!==wanted.size)throw Error('normal_payload_equivalence_failed');
  }
  if(deltaOnly){
    // Timing rehearsal only: this receipt cannot qualify a seed or a promotion.
    for(const op of changes){
      const url=new URL('/get',workerRuntime.url);url.searchParams.set('key',op.key);
      if(op.kind==='delete')await call(url,{},true);
      else {const result=await call(url);verifyMetadata(result.object,op.after);verifyPayload(result,op.after);}
    }
  }
  const expected=finalArchive.prepare('SELECT * FROM objects ORDER BY key').iterate();let seen=0,cursor,done=false,expectedRow=expected.next();
  do{
    const url=new URL('/list',workerRuntime.url);if(cursor)url.searchParams.set('cursor',cursor);const page=await call(url);const payloads=deltaOnly?null:await call(workerRuntime.url+'/verify',{method:'POST',body:JSON.stringify(page.objects.map(o=>o.key))});let payloadIndex=0;
    for(const actual of page.objects){if(expectedRow.done)throw Error('extra_destination_object');const wanted=expectedRow.value;
      verifyMetadata(actual,wanted);
      // Full qualification also reads every body through the unmodified R2 API.
      if(!deltaOnly)verifyPayload(payloads[payloadIndex++],wanted);
      seen++;expectedRow=expected.next();
    }fs.writeFileSync(path.join(out,'progress.json'),JSON.stringify({phase:deltaOnly?'normal-runtime-metadata-readback':'normal-runtime-readback',objectsVerified:seen,total:finalReport.archivedObjects}),{mode:0o600});if(seen%100000===0)console.error('Verified '+seen+(deltaOnly?' object metadata records.':' object payloads.'));if(page.truncated&&(!page.cursor||page.cursor===cursor))throw Error('invalid_list_cursor');cursor=page.cursor;done=!page.truncated;
  }while(!done);
  if(!expectedRow.done||seen!==finalReport.archivedObjects)throw Error('destination_count_mismatch');
  if(deltaOnly){
    const receipt={version:1,purpose:'r2-delta-rehearsal',liveCutover:false,allPayloadsVerified:false,metadataObjectsVerified:seen,deltaPuts,deltaDeletes,logicalSha256:finalReport.logicalSha256,baseLogicalSha256:seedReport.logicalSha256};
    fs.writeFileSync(path.join(out,'delta-qualification.json'),JSON.stringify(receipt,null,2),{flag:'wx',mode:0o600});console.log(JSON.stringify(receipt));return;
  }
  const receipt={version:1,purpose:'r2-restore-qualification',liveCutover:false,completeSourceProjection:finalReport.complete,objectsRestored:seen,originalMetadataPreserved:true,allPayloadsVerified:true,unmodifiedRuntimeVerified:true,logicalSha256:finalReport.logicalSha256,...(values.updated?{deltaPuts,deltaDeletes,baseLogicalSha256:seedReport.logicalSha256}:{})};
  if(digestDepot){
    phase='seal-fully-verified-depot';
    await instance.close();instance=null;
    receipt.physicalDepot=digestDepot(path.join(out,'depot'));
  }
  fs.writeFileSync(path.join(out,'qualification.json'),JSON.stringify(receipt,null,2),{flag:'wx',mode:0o600});console.log(JSON.stringify(receipt));
 }finally{if(instance)await instance.close();if(finalArchive!==archive)finalArchive.close();if(seedArchive!==archive)seedArchive.close();archive.close();for(const file of files.reverse())if(fs.existsSync(file))fs.unlinkSync(file);}
}
if(require.main===module)main().catch(error=>{console.error('Isolated R2 restore failed at '+phase+' ('+(error.code||error.message||'qualification_failed')+'). Live source is unchanged.');process.exitCode=1;});
module.exports={main};
