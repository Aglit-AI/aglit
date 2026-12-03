'use strict';
// Desktop owns compilation; the actual Host alone owns enrolled SSH/VM custody.
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),crypto=require('node:crypto'),zlib=require('node:zlib');
const {parseDevelopmentGeneration}=require('../../host-setup-shared/src/contracts/customer-desktop-development.cjs');
const windows=process.platform==='win32',windowsCustody=windows?require('../../../scripts/deploy/customer-controller-windows-custody.cjs'):undefined;
let nativeSnapshots,nativeSnapshotCount=0;
const root=path.resolve(__dirname,'../../..'),sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const prefixes=['packages/desktop-app/api','packages/desktop-app/electron','packages/desktop-app/controller-support','packages/desktop-app/shared','packages/desktop-app/scripts','packages/desktop-app/src','packages/host-app/electron','packages/host-app/schema','packages/host-setup-shared','packages/runtime-api','packages/model-proxy-service/src','packages/types','packages/crypto','packages/sdk','packages/shared-ui','packages/public-api-client','packages/public-api/src/worker','packages/pipeline-app/src','packages/pipeline-app/scripts','packages/root-workspace','packages/chrome-extension','scripts/dev','scripts/install','scripts/build','scripts/deploy','scripts/sync','scripts/config','scripts/utils','scripts/vm/windows','patches'];
const exact=['packages/desktop-app/package.json','packages/desktop-app/tsconfig.json','packages/desktop-app/tsconfig.electron.json','packages/desktop-app/vite.config.ts','packages/desktop-app/index.html','packages/desktop-app/resources/python-venvs/darwin/manifest.json','package.json','pnpm-lock.yaml','pnpm-workspace.yaml','tsconfig.base.json','nx.json','.npmrc','api.openapi.yaml','runtime-api.openapi.yaml','remote-api.openapi.yaml','packages/desktop-app/store-controller/managed-viewer-route-policy.ts','packages/desktop-app/windows-store-identity.json','scripts/vm/mac/customer-vendor-consumer.schema.json','assets/icons/icon.icns','assets/icons/icon.png'];
const stamp=s=>[s.dev,s.ino,s.uid,s.mode,s.nlink,s.size,s.mtimeMs,s.ctimeMs].join(':');
function bytes(file,maximum=128*1024**2){const before=fs.lstatSync(file),fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{
 if(!before.isFile()||before.isSymbolicLink()||before.uid!==process.getuid()||before.nlink!==1||before.mode&0o022||before.size>maximum||fs.realpathSync(file)!==file||stamp(fs.fstatSync(fd))!==stamp(before))throw Error('Owned immutable Desktop source files are required');
 const b=fs.readFileSync(fd);if(b.length!==before.size||stamp(fs.fstatSync(fd))!==stamp(before)||stamp(fs.lstatSync(file))!==stamp(before))throw Error('Desktop source changed during capture');return b;
 }finally{fs.closeSync(fd)}}
async function readBytes(file,maximum=128*1024**2){
 if(!windows)return bytes(file,maximum);
 const before=fs.lstatSync(file),fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{
  if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.size<0||before.size>Math.min(maximum,128*1024**2)||fs.realpathSync.native(file).toLowerCase()!==file.toLowerCase()||stamp(fs.fstatSync(fd))!==stamp(before))throw Error('Native owned Desktop source files required');
  const b=fs.readFileSync(fd);if(!nativeSnapshots||nativeSnapshotCount>=4096){if(nativeSnapshots)await nativeSnapshots.close();nativeSnapshots=windowsCustody.createWindowsCompilerSnapshotSession({allowEmpty:true,maxFileBytes:128*1024**2});nativeSnapshotCount=0}await nativeSnapshots.admit(file,b);nativeSnapshotCount++;
  if(b.length!==before.size||stamp(fs.fstatSync(fd))!==stamp(before)||stamp(fs.lstatSync(file))!==stamp(before))throw Error('Desktop source changed during native capture');return b;
 }finally{fs.closeSync(fd)}
}
function directory(file,native=true){if(windows){if(native)windowsCustody.admitWindowsDirectory(file,false);else{const s=fs.lstatSync(file);if(!s.isDirectory()||s.isSymbolicLink()||fs.realpathSync.native(file).toLowerCase()!==file.toLowerCase())throw Error('Canonical Desktop output required')}return}const s=fs.lstatSync(file);if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==process.getuid()||s.mode&0o022||fs.realpathSync(file)!==file)throw Error('Owned Desktop output is required');}
async function closeNativeSnapshots(){if(nativeSnapshots){const previous=nativeSnapshots;nativeSnapshots=undefined;nativeSnapshotCount=0;await previous.close()}}

// Synced projects intentionally omit .git, so enumerate the same public paths
// from disk. Excluded segments match the git-based selection below.
const excludedSegment=s=>/^(?:node_modules|dist(?:-.*)?|\.cache|\.git|coverage|proof|workspaces|\.build|\.dev|\.turbo|\.nx)$/.test(s)||s.startsWith('.env');
function listSyncedSource(){
 const out=[];const visit=relative=>{const full=path.join(root,relative);let s;try{s=fs.lstatSync(full)}catch{return}
  if(s.isSymbolicLink())return;if(s.isFile()){out.push(relative);return}if(!s.isDirectory())return;
  for(const name of fs.readdirSync(full)){if(excludedSegment(name))continue;visit(relative+'/'+name);if(out.length>10000)return}};
 for(const p of [...exact,...prefixes])visit(p);return out;
}
async function prepareDevelopmentSource(){
 const synced=!fs.existsSync(path.join(root,'.git'));let baseCommit,selected;
 const admit=p=>!p.split('/').some(excludedSegment)&&!/[\\\r\n\x00]/.test(p)&&!p.split('/').some(s=>!s||s==='.'||s==='..');
 if(synced){
  selected=listSyncedSource().filter(admit).sort();
  const declared=String(process.env.AGLIT_DEPLOY_SOURCE_COMMIT||'').trim().toLowerCase();
  baseCommit=/^[a-f0-9]{40}$/.test(declared)?declared:sha(Buffer.from(selected.join('\0'))).slice(0,40);
  console.warn('[dev] Synced project has no .git; selected '+selected.length+' Desktop source files from disk and using '+(declared===baseCommit?'AGLIT_DEPLOY_SOURCE_COMMIT':'a source-listing digest')+' as the development base commit.');
 }else{
  baseCommit=cp.execFileSync(windows?'git':'/usr/bin/git',['-C',root,'rev-parse','HEAD'],{encoding:'utf8',timeout:5000}).trim();if(!/^[a-f0-9]{40}$/.test(baseCommit))throw Error('Source checkout required');
  const deleted=new Set(cp.execFileSync(windows?'git':'/usr/bin/git',['-C',root,'ls-files','--deleted','-z','--',...exact,...prefixes],{timeout:10000,maxBuffer:16*1024**2}).toString('utf8').split('\0').filter(Boolean));
  selected=cp.execFileSync(windows?'git':'/usr/bin/git',['-C',root,'ls-files','--cached','--others','--exclude-standard','-z','--',...exact,...prefixes],{timeout:10000,maxBuffer:16*1024**2}).toString('utf8').split('\0').filter(Boolean).filter(p=>!deleted.has(p)&&admit(p)).sort();
 }
 if(!selected.length||selected.length>10000)throw Error('Bounded public Desktop source required');let total=0;
 const files=[];for(const p of selected){const b=await readBytes(path.join(root,p));if((total+=b.length)>512*1024**2)throw Error('Desktop source budget exceeded');files.push({path:p,bytes:b.length,sha256:sha(b)})}
 const raw=Buffer.from(JSON.stringify({kind:'aglit-local-development-source-v1',baseCommit,files})),base=path.join(root,'packages/desktop-app/.dev'),out=path.join(base,'source-manifests');
 for(const d of [base,out]){if(windows){if(!fs.existsSync(d))windowsCustody.createPrivateWindowsDirectory(d);windowsCustody.admitWindowsDirectory(d,true)}else{fs.mkdirSync(d,{recursive:true,mode:0o700});directory(d);if(fs.lstatSync(d).mode&0o077)throw Error('Private source manifests required');}}
 const sourceManifest=path.join(out,sha(raw)+'.json');if(fs.existsSync(sourceManifest)){if(!(await readBytes(sourceManifest,4*1024**2)).equals(raw))throw Error('Source manifest changed');}else if(windows)windowsCustody.writePrivateWindowsFile(sourceManifest,raw);else fs.writeFileSync(sourceManifest,raw,{flag:'wx',mode:0o600});return{sourceManifest};
}
async function captureGeneration(directoryPath,sourceManifest){
 if(!path.isAbsolute(directoryPath)||fs.realpathSync(directoryPath)!==directoryPath||!directoryPath.startsWith(path.join(root,'packages/desktop-app')+path.sep)||!path.isAbsolute(sourceManifest))throw Error('Original Desktop compiler output required');
 const source=JSON.parse((await readBytes(sourceManifest,4*1024**2)).toString('utf8')),files=[],directories=[];
 async function walk(d){directory(d,false);directories.push(d);for(const name of fs.readdirSync(d).sort()){const file=path.join(d,name),relative=path.relative(directoryPath,file).split(path.sep).join('/'),s=fs.lstatSync(file);
  if(s.isSymbolicLink())throw Error('Compiled source aliases are unavailable');
  if(relative==='runtime'||relative==='desktop-app/bin'||relative.split('/').includes('node_modules')||/\.(?:node|dylib|so|dll|exe|map)$/.test(name))continue;
  // The Windows source shell loads emitted runtime files. Compiler declarations
  // beside those files are not part of the native guest's source closure.
  if(windows&&/\.d\.(?:cts|mts|ts)$/.test(name))continue;
  if(s.isDirectory())await walk(file);else if(s.isFile()&&(relative.startsWith('desktop-app/')||relative.startsWith('types/schema/'))){const b=await readBytes(file),compressed=zlib.deflateRawSync(b,{level:1});files.push({path:relative,bytes:b.length,sha256:sha(b),compressedBytes:compressed.length,compressedSha256:sha(compressed),base64:compressed.toString('base64')});}
 }}await walk(directoryPath);if(windows)for(let i=0;i<directories.length;i+=256)windowsCustody.admitWindowsDirectoryBatch(directories.slice(i,i+256),false);files.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
 const workerFile=files.find(f=>f.path==='desktop-app/customer-development-worker.json');if(!workerFile)throw Error('Actual Desktop worker receipt required');
 const sourceHash=crypto.createHash('sha256');if(!Array.isArray(source.files)||source.files.length>10000)throw Error('Bounded Desktop source manifest required');for(const row of source.files){if(typeof row.path!=='string'||path.isAbsolute(row.path)||row.path.split('/').some(p=>!p||p==='.'||p==='..'))throw Error('Public source path required');const b=await readBytes(path.join(root,row.path));if(b.length!==row.bytes||sha(b)!==row.sha256)throw Error('Desktop source changed after compilation');sourceHash.update(row.path+'\0');sourceHash.update(b)}
 const worker=JSON.parse(zlib.inflateRawSync(Buffer.from(workerFile.base64,'base64'),{maxOutputLength:4096}).toString('utf8'));if(worker.source!==source.baseCommit||worker.sourceSha256!==sourceHash.digest('hex'))throw Error('Desktop output source changed');
 const manifest={kind:'aglit-desktop-source-generation-manifest-v1',sourceCommit:worker.source,sourceSha256:worker.sourceSha256,files:files.map(({path,bytes,sha256})=>({path,bytes,sha256}))};
 return parseDevelopmentGeneration({kind:'aglit-desktop-source-generation-v1',generationSha256:sha(JSON.stringify(manifest)),manifest,files});
}
function createCustomerDevelopmentGuestAdapter({sourceTransport}){
 if(!sourceTransport||typeof sourceTransport.publishDesktopGeneration!=='function'||typeof sourceTransport.waitForDesktopGeneration!=='function')throw Error('Original Host source transport required');let closed=false;
 return{prepareBuild:async()=>{if(closed)throw Error('Desktop source session closed');return prepareDevelopmentSource()},
  stageGeneration:async({directory,sourceManifest,initial})=>{if(closed)throw Error('Desktop source session closed');return sourceTransport.publishDesktopGeneration(await captureGeneration(directory,sourceManifest),{initial:initial===true})},
  activateGeneration:async(staged)=>{if(closed)throw Error('Desktop source session closed');return sourceTransport.waitForDesktopGeneration(staged.generationId)},
  close:async()=>{closed=true;sourceTransport.cancelDesktopGeneration?.();await closeNativeSnapshots();}};
}
module.exports={createCustomerDevelopmentGuestAdapter,prepareDevelopmentSource,captureGeneration};
