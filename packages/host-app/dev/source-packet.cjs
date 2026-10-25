const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),crypto=require('node:crypto');
async function captureDevelopmentNativeResources(){
 const root=path.resolve(__dirname,'../../..');
 // Source development builds the same helper as packaging on the developer Mac;
 // a fresh guest must not require Xcode or silently omit native capture support.
 if(process.env.AGLIT_DEV_PREBUILT_CAPTURE!=='1')await new Promise((resolve,reject)=>{
  const child=cp.spawn(process.execPath,[path.join(root,'packages/desktop-app/scripts/build-screen-capture-helper.js'),'--dev'],
   {cwd:root,env:{...process.env,ELECTRON_RUN_AS_NODE:'1',CSC_NAME:'Aglit AI, Inc. (8DVJD3J343)'},stdio:['ignore','ignore','inherit']});
  let failed=false;child.once('error',()=>{failed=true;});
  child.once('close',code=>code===0&&!failed?resolve():reject(Error('Development capture helper build failed')));
 });
 const bin=path.join(root,'packages/desktop-app/dist-dev-electron/desktop-app/bin');
 return ['screen-capture-helper','screen-capture-helper.app/Contents/Info.plist','screen-capture-helper.app/Contents/_CodeSignature/CodeResources','screen-capture-helper.app/Contents/MacOS/screen-capture-helper'].map(name=>{
  const file=path.join(bin,name),st=fs.lstatSync(file);
  if(!st.isFile()||st.isSymbolicLink()||st.uid!==process.getuid()||st.size>16*1024**2)throw Error('Owned development capture helper required');
  const bytes=fs.readFileSync(file);
  return {name,sha256:crypto.createHash('sha256').update(bytes).digest('hex'),bytes:bytes.toString('base64')};
 });
}
async function captureDevelopmentSource(signal){
signal?.throwIfAborted();
const root=path.resolve(__dirname,'../../..');
const baseCommit=cp.execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim();
const exact=new Set(['packages/host-app/dev/source-packet.cjs','packages/host-app/dev/host-source-build.cjs','packages/desktop-app/resources/python-venvs/darwin/manifest.json','packages/host-app/src/managed-viewer-route-policy.ts','packages/host-app/windows-store-identity.json','scripts/vm/mac/customer-vendor-consumer.schema.json','package.json','pnpm-lock.yaml','pnpm-workspace.yaml','tsconfig.base.json','nx.json','.npmrc','api.openapi.yaml','runtime-api.openapi.yaml','remote-api.openapi.yaml','packages/desktop-app/package.json','packages/desktop-app/tsconfig.json','packages/desktop-app/tsconfig.electron.json','packages/desktop-app/vite.config.ts','packages/desktop-app/index.html','packages/model-proxy-service/package.json','packages/model-proxy-service/tsconfig.json','packages/pipeline-app/package.json','packages/public-api-client/package.json','assets/icons/icon.icns','assets/icons/icon.png']);
// Shared native Host modules import these fixed scripts while bundling the Mac
// runtime too. Transfer source only; this does not execute Windows provisioning.
for(const file of ['complete-new-windows-guest-boot.ps1','repair-new-windows-virtual-disk-boot.ps1','provision-windows-virtual-disk.ps1'])exact.add('scripts/vm/windows/'+file);
const prefixes=['packages/chrome-extension/','packages/host-app/electron/','packages/host-app/schema/','packages/desktop-app/api/','packages/desktop-app/electron/','packages/desktop-app/shared/','packages/desktop-app/scripts/','packages/desktop-app/src/','packages/host-setup-shared/','packages/model-proxy-service/src/','packages/types/','packages/crypto/','packages/sdk/src/','packages/sdk/scripts/','packages/sdk/provider-spi/','packages/sdk/model-spi/','packages/sdk/javascript/','packages/shared-ui/','packages/public-api-client/','packages/public-api/src/worker/','packages/root-workspace/','packages/pipeline-app/src/','packages/pipeline-app/scripts/','scripts/dev/','scripts/install/','scripts/build/','scripts/deploy/','scripts/sync/','scripts/music/','scripts/config/','scripts/utils/','patches/'];
let selected=cp.execFileSync('git',['ls-files','--cached','--others','--exclude-standard','-z'],{cwd:root,maxBuffer:16*1024*1024}).toString('utf8').split('\0').filter(file=>file&&(exact.has(file)||/^packages\/sdk\/[^/]+\.(?:json|[cm]?js|ts)$/.test(file)||/^packages\/desktop-app\/[^/]+\.(?:json|[cm]?js|ts|ya?ml|html|css)$/.test(file)||prefixes.some(prefix=>file.startsWith(prefix)))).filter(file=>!file.split('/').slice(0,-1).some(part=>/^(?:node_modules|dist(?:-.*)?|\.cache|coverage|proof|workspaces)$/.test(part))&&!/(^|\/)\.env(?:\.[^/]*)?(?:\/|$)/.test(file)&&!file.includes('\n')).sort();
const missing=selected.filter(file=>!fs.existsSync(path.join(root,file)));if(missing.length)throw Error('Materialize the local development source dependency closure before setup');
const sourceRows=()=>selected.map(file=>{const p=path.join(root,file),st=fs.lstatSync(p);if(!st.isFile()||st.isSymbolicLink()||st.uid!==process.getuid()||st.nlink!==1||st.size>128*1024**2)throw Error('Regular source inputs required');const bytes=fs.readFileSync(p);return{path:file,bytes:bytes.length,sha256:crypto.createHash('sha256').update(bytes).digest('hex')};});
const originalRows=sourceRows();
const registry=cp.execFileSync('git',['show',baseCommit+':packages/pipeline-app/data/managed-device-registry.json'],{cwd:root,maxBuffer:1048576});let fleet;
try{fleet=JSON.parse(require(path.join(root,'scripts/deploy/customer-guest-public-fleet.cjs')).derivePublicFleetExclusions(registry));}finally{registry.fill(0)}
// Content identifies compilation; the cached manifest retains its actual build commit.
const sourceId=crypto.createHash('sha256').update(JSON.stringify({files:originalRows,fleet})).digest('hex');
const compiled=await require('./host-source-build.cjs').buildHostSource(root,sourceId,signal,{baseCommit,paths:selected});
signal?.throwIfAborted();
if(!compiled.sourceManifest||compiled.sourceManifest.kind!=='aglit-local-development-source-v1'||! /^[a-f0-9]{40}$/.test(compiled.sourceManifest.baseCommit)||
 Object.keys(compiled.sourceManifest).sort().join(',')!=='baseCommit,files,kind'||JSON.stringify(compiled.sourceManifest.files)!==JSON.stringify(originalRows)||
 JSON.stringify(sourceRows())!==JSON.stringify(originalRows))throw Error('Compiled development source content changed');
selected=[...new Set([...selected,...compiled.files])].sort();
const entries=selected.map(file=>{const p=path.join(root,file),s=fs.lstatSync(p);if(!s.isFile()||s.isSymbolicLink())throw Error('Regular source and host-compiled resources required');const bytes=fs.readFileSync(p);return{path:file,bytes:bytes.length,sha256:crypto.createHash('sha256').update(bytes).digest('hex')};});
if(entries.length>10000||entries.some(entry=>entry.bytes>128*1024**2)||entries.reduce((sum,entry)=>sum+entry.bytes,0)>512*1024**2)throw Error('Host-compiled development payload exceeds its bounded guest manifest');
for(const row of compiled.sourceManifest.files){const transferred=entries.find(entry=>entry.path===row.path);if(!transferred||JSON.stringify(transferred)!==JSON.stringify(row))throw Error('Source changed after physical-host compilation');}
const manifest={kind:'aglit-local-development-transfer-v1',baseCommit:compiled.sourceManifest.baseCommit,files:entries};const raw=Buffer.from(JSON.stringify(manifest)),id=crypto.createHash('sha256').update(raw).digest('hex');const out=path.join(root,'packages/host-app/.dev','guest-source-'+id);fs.mkdirSync(out,{recursive:true,mode:0o700});const manifestFile=path.join(out,'manifest.json'),archiveFile=path.join(out,'source-v2.tar.xz');if(fs.existsSync(manifestFile)){if(!fs.readFileSync(manifestFile).equals(raw))throw Error('Original source snapshot changed');}else fs.writeFileSync(manifestFile,raw,{flag:'wx',mode:0o600});const list=path.join(out,'files');if(!fs.existsSync(list))fs.writeFileSync(list,selected.join('\n')+'\n',{flag:'wx',mode:0o600});if(!fs.existsSync(archiveFile)){
 const temporary=archiveFile+'.'+crypto.randomUUID()+'.partial';fs.closeSync(fs.openSync(temporary,'wx',0o600));
 try{await new Promise((resolve,reject)=>{const child=cp.spawn('/usr/bin/tar',['-cJf',temporary,'--options','xz:compression-level=1','-C',root,'-T',list],{env:{...process.env,COPYFILE_DISABLE:'1'},signal,stdio:'ignore'});child.once('error',reject);child.once('close',code=>code===0?resolve():reject(Error('Development source compression failed')));});fs.renameSync(temporary,archiveFile);}
 finally{if(fs.existsSync(temporary))fs.unlinkSync(temporary);}
}const archive=fs.readFileSync(archiveFile);if(archive.length>48*1024**2)throw Error('Host-compiled development archive exceeds its guest transport bound');console.info(JSON.stringify({kind:'aglit-development-source-packet-v1',files:entries.length,archiveBytes:archive.length,checkoutCommit:baseCommit,compiledSourceCommit:compiled.sourceManifest.baseCommit,compiledRuntime:compiled.relative}));return{archiveFormat:'tar.xz',compiledRuntime:compiled.relative,sourceManifest:compiled.sourceManifest,manifest,archive:archive.toString('base64'),archiveSha256:crypto.createHash('sha256').update(archive).digest('hex'),fleet};
}
module.exports={captureDevelopmentSource,captureDevelopmentNativeResources};
