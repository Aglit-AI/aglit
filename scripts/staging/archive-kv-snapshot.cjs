#!/usr/bin/env node
'use strict';
// Copy the original private store, then read only the copies through Miniflare.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {DatabaseSync,backup}=require('node:sqlite'),{parseArgs}=require('node:util'),{createHash}=require('node:crypto'),{createRequire}=require('node:module');
let phase='preflight';
function directory(p){const s=fs.lstatSync(p);if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==process.getuid()||fs.realpathSync(p)!==p)throw Error('original_owner_required');}
async function main(){
 process.umask(0o077);const {values}=parseArgs({options:{out:{type:'string'}}}),state=path.join(os.homedir(),'.aglit-ai/staging'),root=path.join(state,'migration-efto127'),out=values.out;directory(root);
 if(!out||path.dirname(out)!==root||fs.existsSync(out))throw Error('new_private_output_required');
 const slot=path.basename(fs.realpathSync(path.join(state,'current')));if(!['a','b'].includes(slot))throw Error('original_slot_required');const install=path.join(state,'server-install-'+slot),load=createRequire(path.join(install,'package.json')),manifest=JSON.parse(fs.readFileSync(path.join(install,'node_modules/@aglit-ai/server/dist/bindings.json'),'utf8'));
 if(!Array.isArray(manifest.kv)||manifest.kv.length>40||manifest.kv.some(n=>!/^[_A-Z][_A-Z0-9]*$/.test(n)))throw Error('bounded_installed_bindings_required');
 fs.mkdirSync(out,{mode:0o700});const copies=path.join(out,'kv');let files=0,databases=0;
 async function copy(source,destination,depth){directory(source);if(depth>5)throw Error('bounded_copy_required');fs.mkdirSync(destination,{mode:0o700});for(const entry of fs.readdirSync(source,{withFileTypes:true})){const original=path.join(source,entry.name),target=path.join(destination,entry.name),s=fs.lstatSync(original);if(s.isSymbolicLink()||s.uid!==process.getuid())throw Error('original_entry_required');if(s.isDirectory()){await copy(original,target,depth+1);continue;}if(!s.isFile()||++files>20000)throw Error('bounded_files_required');if(/\.sqlite-(wal|shm)$/.test(entry.name))continue;if(entry.name.endsWith('.sqlite')){if(++databases>40)throw Error('bounded_databases_required');await require('./snapshot-source-sqlite.cjs').withSourceDatabase(original,out,process.env.AGLIT_FROZEN_CAPTURE==='1',db=>backup(db,target));}else{if(s.size>32*1024**2)throw Error('bounded_value_required');fs.copyFileSync(original,target,fs.constants.COPYFILE_EXCL|fs.constants.COPYFILE_FICLONE);fs.chmodSync(target,0o600);}}}
 phase='copy';await copy(path.join(state,'server/kv'),copies,0);
 const file=path.join(out,'archive.sqlite');fs.closeSync(fs.openSync(file,'wx',0o600));const archive=new DatabaseSync(file);archive.exec('CREATE TABLE entries(namespace TEXT NOT NULL,key TEXT NOT NULL,value BLOB NOT NULL,expiration INTEGER,metadata TEXT NOT NULL,payload_sha256 TEXT NOT NULL,PRIMARY KEY(namespace,key));');
 const insert=archive.prepare('INSERT INTO entries VALUES (?,?,?,?,?,?)'),{Miniflare,Log,LogLevel}=load('miniflare');let mf,count=0,bytes=0;const namespaces=[],digest=createHash('sha256');
 try{
  phase='copied-runtime';mf=new Miniflare({host:'127.0.0.1',port:0,cf:false,log:new Log(LogLevel.NONE),kvPersist:copies,workers:[{name:'aglit-enterprise-server',modules:true,script:'export default {fetch(){return new Response(null,{status:404})}}',compatibilityDate:manifest.compatibilityDate,compatibilityFlags:manifest.compatibilityFlags,kvNamespaces:manifest.kv}]});await mf.ready;
  phase='export';for(const namespace of [...manifest.kv].sort()){const kv=await mf.getKVNamespace(namespace),keys=[];let cursor;
   do{const page=await kv.list({limit:1000,cursor});keys.push(...page.keys);if(page.list_complete)break;if(!page.cursor||page.cursor===cursor||keys.length>20000)throw Error('bounded_namespace_required');cursor=page.cursor;}while(true);
   keys.sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);let records=0;
   for(const key of keys){const result=await kv.getWithMetadata(key.name,{type:'arrayBuffer'});if(result.value===null){if(key.expiration&&key.expiration<=Math.floor(Date.now()/1000))continue;throw Error('copied_value_missing');}const payload=Buffer.from(result.value),metadata=JSON.stringify(result.metadata),expiration=key.expiration??null,payloadHash=createHash('sha256').update(payload).digest('hex');insert.run(namespace,key.name,payload,expiration,metadata,payloadHash);digest.update(JSON.stringify([namespace,key.name,expiration,metadata,payloadHash])+'\n');count++;records++;bytes+=payload.length;}
   namespaces.push({namespace,records});
  }
  const report={version:1,purpose:'kv-source-projection',consistentSnapshot:false,databasesCopied:databases,namespaces,records:count,bytes,logicalSha256:digest.digest('hex')};fs.writeFileSync(path.join(out,'snapshot.json'),JSON.stringify(report,null,2),{flag:'wx',mode:0o600});console.log(JSON.stringify(report));
 }finally{if(mf)await mf.dispose();archive.close();}
}
if(require.main===module||process.argv[1]==='-')main().catch(error=>{console.error('Original KV projection failed at '+phase+' ('+(error.code||'projection_check_failed')+'). Live source is unchanged.');process.exitCode=1;});
module.exports={main};
