#!/usr/bin/env node
'use strict';
// Qualification export only. Per-database backups are not a global cutover snapshot.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {backup}=require('node:sqlite');
const {withSourceDatabase}=require('./snapshot-source-sqlite.cjs');
const {createRequire}=require('node:module');
const {pathToFileURL}=require('node:url');
const {randomBytes,createHash}=require('node:crypto');
const {parseArgs}=require('node:util');
let phase='preflight';
function directory(file){const stat=fs.lstatSync(file);if(!stat.isDirectory()||stat.isSymbolicLink()||stat.uid!==process.getuid()||fs.realpathSync(file)!==file)throw Error('Original-owner directory required');}
async function main(){
 process.umask(0o077);
 const {values}=parseArgs({options:{tools:{type:'string'},out:{type:'string'}}});
 const state=path.join(os.homedir(),'.aglit-ai/staging');directory(state);
 const workspace=path.join(state,'migration-efto127');directory(workspace);
 const tools=values.tools,out=values.out;
 if(!tools||!out||!path.isAbsolute(tools)||!path.isAbsolute(out)||path.dirname(out)!==workspace||fs.existsSync(out))throw Error('Explicit new original-owner qualification output required');
 directory(tools);
 const slot=path.basename(fs.realpathSync(path.join(state,'current')));
 if(!['a','b'].includes(slot))throw Error('Original installed Staging slot required');
 const install=path.join(state,'server-install-'+slot);directory(install);
 const load=createRequire(path.join(install,'package.json'));
 const toolLoad=createRequire(path.join(tools,'package.json'));
 phase='installed-manifest';
 const manifest=JSON.parse(fs.readFileSync(path.join(install,'node_modules/@aglit-ai/server/dist/bindings.json'),'utf8'));
 const previous=path.join(state,'server-install-'+(slot==='a'?'b':'a'),'node_modules/@aglit-ai/server/dist/bindings.json');
 const bindings={...JSON.parse(fs.readFileSync(previous,'utf8')).durableObjects,...manifest.durableObjects};
 if(!manifest.durableObjects||Object.keys(bindings).length>40)throw Error('Bounded installed binding manifest required');
 const classes=new Map();for(const [binding,value]of Object.entries(bindings)){
  if(!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(binding)||!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(value.className)||value.useSQLite!==true)throw Error('SQLite binding required');
  classes.set(value.className,binding);
 }
 phase='database-backups';
 fs.mkdirSync(out,{mode:0o700});
 const copies=path.join(out,'do'),exportsDirectory=path.join(out,'exports');
 fs.mkdirSync(copies,{mode:0o700});fs.mkdirSync(exportsDirectory,{mode:0o700});
 const source=path.join(state,'server/do');directory(source);
 const objects=[];let copied=0;
 for(const entry of fs.readdirSync(source,{withFileTypes:true})){
  if(!entry.isDirectory()||entry.isSymbolicLink())throw Error('Unexpected Durable Object storage path');
  const prefix='aglit-enterprise-server-';
  const className=entry.name.slice(prefix.length);
  if(!entry.name.startsWith(prefix)||!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(className))throw Error('Unknown stored Durable Object class');
  // Retired classes remain exportable without restoring their application code.
  if(!classes.has(className)){const binding='MIGRATION_ARCHIVE_'+className;if(bindings[binding])throw Error('Unknown stored Durable Object class');classes.set(className,binding);bindings[binding]={className,useSQLite:true};}
  const original=path.join(source,entry.name),destination=path.join(copies,entry.name);directory(original);fs.mkdirSync(destination,{mode:0o700});
  for(const file of fs.readdirSync(original)){
   const full=path.join(original,file),stat=fs.lstatSync(full);
   if(!stat.isFile()||stat.isSymbolicLink()||stat.uid!==process.getuid())throw Error('Unexpected Durable Object database path');
   if(/\.(sqlite|sqlite3|db)-(wal|shm)$/.test(file))continue;
   if(!/\.(sqlite|sqlite3|db)$/.test(file))throw Error('Unknown Durable Object storage file');
   if(++copied>100)throw Error('Durable Object database limit exceeded');
   await withSourceDatabase(full,out,process.env.AGLIT_FROZEN_CAPTURE==='1',database=>backup(database,path.join(destination,file)));
   const id=file.replace(/\.(sqlite|sqlite3|db)$/,'');
   if(/^[a-f0-9]{64}$/.test(id))objects.push({binding:classes.get(className),className,archived:!Object.values(manifest.durableObjects).some(value=>value.className===className),id});
   else if(file!=='metadata.sqlite')throw Error('Unknown persisted Durable Object identity');
  }
 }
 phase='wrapper-compilation';
 const migrator=toolLoad.resolve('@rivet-dev/durable-object-migrator/worker');
 const code=`import {DurableObject} from 'cloudflare:workers';\nimport {migratable,migrationRoute} from ${JSON.stringify(migrator)};\nclass SnapshotObject extends DurableObject {}\n${[...classes.keys()].map(name=>'export const '+name+'=migratable(SnapshotObject);').join('\n')}\nexport default {fetch(request,env){return migrationRoute(request,env,{token:env.WORKER_MIGRATOR_TOKEN})??new Response(null,{status:404});}};`;
 const bundled=toolLoad('esbuild').buildSync({stdin:{contents:code,resolveDir:tools,sourcefile:'durable-snapshot-worker.mjs'},bundle:true,write:false,format:'esm',platform:'neutral',target:'es2022',external:['cloudflare:*','node:*'],logLevel:'silent'}).outputFiles[0].text;
 const {Miniflare,Log,LogLevel}=load('miniflare');
 const token=randomBytes(32).toString('hex');
 let mf;
 const report={version:1,purpose:'durable-object-qualification',consistentSnapshot:false,databasesCopied:copied,objectsExported:0,namedObjects:0,pages:0,bytes:0};
 try{
  phase='snapshot-runtime';
  mf=new Miniflare({host:'127.0.0.1',port:0,cf:false,log:new Log(LogLevel.NONE),durableObjectsPersist:copies,workers:[{name:'aglit-enterprise-server',modules:true,script:bundled,compatibilityDate:manifest.compatibilityDate,compatibilityFlags:manifest.compatibilityFlags,bindings:{WORKER_MIGRATOR_TOKEN:token},durableObjects:bindings}]});
  const address=String(await mf.ready);
  const {createClient}=await import(pathToFileURL(toolLoad.resolve('@rivet-dev/durable-object-migrator/client')).href);
  const client=createClient({workerUrl:address,token});
  phase='object-export';
  for(const [index,object]of objects.entries()){
   const resolved=await client.resolve(object.binding,{id:object.id});
   if(resolved.id!==object.id)throw Error('Unknown persisted Durable Object identity');
   if(typeof resolved.name==='string')object.name=resolved.name;
   const fd=fs.openSync(path.join(exportsDirectory,index+'.ndjson'),'wx',0o600),hash=createHash('sha256');let bytes=0;
   try{for await(const page of client.exportObject(object)){const line=JSON.stringify(page)+'\n';fs.writeFileSync(fd,line);hash.update(line);bytes+=Buffer.byteLength(line);report.pages++;}fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
   fs.writeFileSync(path.join(exportsDirectory,index+'.json'),JSON.stringify({...object,sha256:hash.digest('hex'),bytes}),{flag:'wx',mode:0o600});
   report.objectsExported++;if(object.name!==undefined)report.namedObjects++;report.bytes+=bytes;
  }
  fs.writeFileSync(path.join(out,'qualification.json'),JSON.stringify(report,null,2),{flag:'wx',mode:0o600});
  console.log(JSON.stringify(report));
 }finally{if(mf)await mf.dispose();}
}
if(require.main===module||process.argv[1]==='-')main().catch(error=>{const safe=['Original-owner directory required','Explicit new original-owner qualification output required','Original installed Staging slot required','Bounded installed binding manifest required','SQLite binding required','Unexpected Durable Object storage path','Unknown stored Durable Object class','Unexpected Durable Object database path','Unknown Durable Object storage file','Durable Object database limit exceeded','Unknown persisted Durable Object identity'];console.error('Durable Object qualification export failed at '+phase+': '+(safe.includes(error.message)?error.message:error.code||'qualification_check_failed')+'. Original store is unchanged; private qualification output is preserved.');process.exitCode=1;});
module.exports={main};
