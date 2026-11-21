#!/usr/bin/env node
'use strict';
// Original-owner, read-only source projection. Live backups are not a cutover snapshot.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {DatabaseSync,backup}=require('node:sqlite'),{createHash}=require('node:crypto'),{parseArgs}=require('node:util');
const {withSourceDatabase}=require('./snapshot-source-sqlite.cjs');
function directory(p){const s=fs.lstatSync(p);if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==process.getuid()||fs.realpathSync(p)!==p)throw Error('original_owner_required');}
async function main(){
 process.umask(0o077);const {values}=parseArgs({options:{out:{type:'string'},limit:{type:'string'},'base-archive':{type:'string'},thin:{type:'boolean'}}}),state=path.join(os.homedir(),'.aglit-ai/staging'),root=path.join(state,'migration-efto127'),out=values.out;
 if(values.thin&&(!values['base-archive']||values.limit!==undefined))throw Error('thin_archive_requires_full_base');
 directory(root);if(!out||path.dirname(out)!==root||fs.existsSync(out))throw Error('new_private_output_required');const limit=values.limit===undefined?1000000:Number(values.limit);if(!Number.isSafeInteger(limit)||limit<1||limit>1000000)throw Error('bounded_projection_required');
 const slot=path.basename(fs.realpathSync(path.join(state,'current')));if(!['a','b'].includes(slot))throw Error('original_slot_required');const manifest=JSON.parse(fs.readFileSync(path.join(state,'server-install-'+slot,'node_modules/@aglit-ai/server/dist/bindings.json'),'utf8'));
 if(manifest.r2.length!==1||!/^[A-Z][A-Z0-9_]*$/.test(manifest.r2[0]))throw Error('single_qualified_bucket_required');const binding=manifest.r2[0],metadata=path.join(state,'server/r2/miniflare-R2BucketObject'),blobs=path.join(state,'server/r2',binding,'blobs');directory(metadata);directory(blobs);
 let base,baseObject,baseChunks,baseHash,reused=0;if(values['base-archive']){const prior=values['base-archive'];if(path.dirname(prior)!==root)throw Error('private_base_required');directory(prior);const report=JSON.parse(fs.readFileSync(path.join(prior,'snapshot.json'),'utf8'));if(report.purpose!=='r2-source-projection'||!report.complete||report.thin||report.binding!==binding||!/^[a-f0-9]{64}$/.test(report.logicalSha256))throw Error('complete_base_required');baseHash=report.logicalSha256;base=new DatabaseSync(path.join(prior,'archive.sqlite'),{readOnly:true});baseObject=base.prepare('SELECT * FROM objects WHERE key=?');baseChunks=base.prepare('SELECT bytes FROM blob_chunks WHERE blob_id=? ORDER BY idx');}
 fs.mkdirSync(out,{mode:0o700});const frozen=process.env.AGLIT_FROZEN_CAPTURE==='1';let source;
 for(const name of fs.readdirSync(metadata)){if(!/^[a-f0-9]{64}\.sqlite$/.test(name))continue;const full=path.join(metadata,name),s=fs.lstatSync(full);if(!s.isFile()||s.isSymbolicLink()||s.uid!==process.getuid())throw Error('original_metadata_required');
  if(await withSourceDatabase(full,out,frozen,db=>db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='_mf_objects'").get())){if(source)throw Error('ambiguous_bucket_metadata');source=full;}}
 if(!source)throw Error('original_bucket_required');await withSourceDatabase(source,out,frozen,db=>backup(db,path.join(out,'source.sqlite')));
 const snapshot=new DatabaseSync(path.join(out,'source.sqlite'),{readOnly:true});const file=path.join(out,'archive.sqlite');fs.closeSync(fs.openSync(file,'wx',0o600));const archive=new DatabaseSync(file);let count=0,bytes=0;const digest=createHash('sha256');
 try{
  const total=snapshot.prepare('SELECT COUNT(*) AS n FROM _mf_objects').get().n;
  for(const name of ['_mf_multipart_uploads','_mf_parts'])if(snapshot.prepare("SELECT 1 FROM sqlite_schema WHERE name=? AND type='table'").get(name)&&snapshot.prepare('SELECT COUNT(*) AS n FROM '+JSON.stringify(name)).get().n)throw Error('multipart_projection_requires_qualification');
  archive.exec('CREATE TABLE objects (key TEXT PRIMARY KEY,version TEXT NOT NULL,size INTEGER NOT NULL,etag TEXT NOT NULL,uploaded INTEGER NOT NULL,http_metadata TEXT NOT NULL,custom_metadata TEXT NOT NULL,checksums TEXT NOT NULL,storage_class TEXT NOT NULL,blob_id TEXT,multipart_upload_id TEXT,payload_sha256 TEXT NOT NULL); CREATE TABLE blob_chunks(blob_id TEXT NOT NULL,idx INTEGER NOT NULL,bytes BLOB NOT NULL,PRIMARY KEY(blob_id,idx));');
  const objectInsert=archive.prepare('INSERT INTO objects VALUES (?,?,?,?,?,?,?,?,?,?,?,?)'),chunkInsert=archive.prepare('INSERT INTO blob_chunks VALUES (?,?,?)');archive.exec('BEGIN');
  for(const row of snapshot.prepare('SELECT * FROM _mf_objects ORDER BY key LIMIT ?').iterate(limit)){
   if(!Number.isSafeInteger(row.size)||row.size<0||row.size>64*1024**2||!Number.isSafeInteger(row.uploaded)||typeof row.key!=='string'||typeof row.version!=='string'||typeof row.etag!=='string')throw Error('unsupported_object_metadata');
   const previous=values.thin?baseObject.get(row.key):null;
   if(previous&&previous.blob_id===row.blob_id&&previous.version===row.version&&previous.size===row.size&&previous.etag===row.etag&&previous.uploaded===row.uploaded&&previous.http_metadata===(row.http_metadata??'{}')&&previous.custom_metadata===(row.custom_metadata??'{}')&&previous.checksums===(row.checksums??'{}')&&previous.storage_class==='Standard'&&/^[a-f0-9]{64}$/.test(previous.payload_sha256)){
    const fields=[previous.key,previous.version,previous.size,previous.etag,previous.uploaded,previous.http_metadata,previous.custom_metadata,previous.checksums,previous.storage_class];
    objectInsert.run(...fields,previous.blob_id,null,previous.payload_sha256);
    digest.update(JSON.stringify([...fields,previous.payload_sha256])+'\n');count++;bytes+=previous.size;reused++;
    if(count%1000===0)archive.exec('COMMIT; BEGIN');
    continue;
   }
   let payload;const prior=baseObject?.get(row.key);if(prior&&prior.blob_id===row.blob_id&&prior.version===row.version&&prior.size===row.size&&prior.etag===row.etag&&/^[a-f0-9]{32}$/.test(row.etag)){payload=Buffer.concat(baseChunks.all(prior.blob_id).map(v=>Buffer.from(v.bytes)));if(payload.length!==row.size||createHash('sha256').update(payload).digest('hex')!==prior.payload_sha256)throw Error('base_payload_integrity_failed');reused++;}else if(row.blob_id===null&&row.size===0)payload=Buffer.alloc(0);else{if(typeof row.blob_id!=='string'||!/^[A-Za-z0-9_-]{1,200}$/.test(row.blob_id))throw Error('unsupported_blob_identity');const fd=fs.openSync(path.join(blobs,row.blob_id),fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{const s=fs.fstatSync(fd);if(!s.isFile()||s.uid!==process.getuid()||s.size!==row.size)throw Error('blob_size_or_owner_mismatch');payload=fs.readFileSync(fd);}finally{fs.closeSync(fd);}}
   if(/^[a-f0-9]{32}$/.test(row.etag)&&createHash('md5').update(payload).digest('hex')!==row.etag)throw Error('original_payload_etag_mismatch');
   const httpMetadata=row.http_metadata??'{}',customMetadata=row.custom_metadata??'{}',checksums=row.checksums??'{}';for(const field of [httpMetadata,customMetadata,checksums])if(!JSON.parse(field)||typeof JSON.parse(field)!=='object')throw Error('metadata_json_required');
   const blob=row.blob_id??'empty-'+createHash('sha256').update(row.key).digest('hex'),payloadHash=createHash('sha256').update(payload).digest('hex');
   objectInsert.run(row.key,row.version,row.size,row.etag,row.uploaded,httpMetadata,customMetadata,checksums,'Standard',blob,null,payloadHash);
   for(let i=0;i<payload.length;i+=512*1024)chunkInsert.run(blob,i/(512*1024),payload.subarray(i,i+512*1024));
   digest.update(JSON.stringify([row.key,row.version,row.size,row.etag,row.uploaded,httpMetadata,customMetadata,checksums,'Standard',payloadHash])+'\n');count++;bytes+=payload.length;
   if(count%1000===0){archive.exec('COMMIT; BEGIN');if(count%100000===0)console.error('Archived '+count+' object payloads.');}
  }
  archive.exec('COMMIT');const report={version:1,purpose:'r2-source-projection',consistentSnapshot:false,binding,bucket:binding.toLowerCase().replaceAll('_','-'),sourceObjects:total,archivedObjects:count,bytes,reusedVerifiedPayloads:values.thin?0:reused,complete:count===total,logicalSha256:digest.digest('hex'),...(values.thin?{thin:true,baseLogicalSha256:baseHash,unchangedPayloadsNotCopied:reused}:{})};fs.writeFileSync(path.join(out,'snapshot.json'),JSON.stringify(report,null,2),{flag:'wx',mode:0o600});console.log(JSON.stringify(report));
 }finally{archive.close();snapshot.close();if(base)base.close();}
}
if(require.main===module||process.argv[1]==='-')main().catch(error=>{console.error('Original R2 projection failed ('+(error.code||'projection_check_failed')+'). Live source is unchanged; partial private output is retained.');process.exitCode=1;});
module.exports={main};
