#!/usr/bin/env node
'use strict';
// Device-local compiled artifacts only: no source watcher, cloud account or deploy path.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),http=require('node:http');
const net=require('node:net');
const {spawn,execFileSync}=require('node:child_process');
const {readSharedEngine}=require('./open-orange.cjs');
const ORIGIN='https://staging.aglit.ai';
const OPEN_ORANGE_VERSION='1.0.3';
// Blue/green: each release slot runs as its own launchd job with its own loopback
// ports and server state. The TLS gateway pool (upstreams.json) admits new requests to
// one slot; a slot leaving admission keeps every request and stream it carries and
// retires itself once idle. 58987 stays the stable local front: the admitted slot
// holds it as an alias for local consumers (Stripe test listener, deploy checks).
// The legacy single service keeps 58987/58988 and the original server state.
const SLOTS=['a','b','c'];
const LEGACY_PORTS={front:58987,server:58988};
const SLOT_PORTS={a:{front:58977,server:58978},b:{front:58967,server:58968},c:{front:58957,server:58958}};
const ALIAS_PORT=58987;
const slotLabel=slot=>'ai.aglit.staging.api.'+slot;
const upstreamsPath=state=>path.join(state,'upstreams.json');
const slotStateDirectory=(state,slot)=>path.join(state,'server-slots',slot);
// Written by the installer when a slot leaves admission; removed when it is reused.
const drainingMarker=(state,slot)=>path.join(slotStateDirectory(state,slot),'draining');
// A draining slot exits once it carried nothing for IDLE_RETIRE_MS (but not before
// DRAIN_SETTLE_MS, so requests the gateway assigned just before the switch arrive),
// or after MAX_DRAIN_MS however busy it is.
const DRAIN_SETTLE_MS=10000,IDLE_RETIRE_MS=5000,MAX_DRAIN_MS=12*3600000;
function stagingServerRuntime(state){
 const directory=path.join(state,'server');
 if(['kv','r2','do'].some(name=>fs.existsSync(path.join(directory,name))))throw Error('Migrate legacy Staging storage before starting OpenOrange');
 return 'open-orange';
}
function installedOpenOrange(install){
 const root=path.join(install,'node_modules/open-orange');
 const cli=path.join(install,'node_modules/.bin/orange');
 const pkg=JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8'));
 if(fs.realpathSync(root)!==root||pkg.name!=='open-orange'||pkg.version!==OPEN_ORANGE_VERSION||
    !['./dist/bin.js','dist/bin.js'].includes(pkg.bin?.orange)||fs.realpathSync(cli)!==path.join(root,'dist/bin.js'))
  throw Error('Pinned installed OpenOrange required for Staging');
 return cli;
}
function privateJson(file){
 const s=fs.lstatSync(file);
 if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.uid!==process.getuid()||(s.mode&0o077))throw Error('Owner-only staging configuration required: '+path.basename(file));
 return JSON.parse(fs.readFileSync(file,'utf8'));
}
function digest(file){return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');}
function privateBytes(file){
 const s=fs.lstatSync(file);
 if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.uid!==process.getuid()||(s.mode&0o077)||fs.realpathSync(file)!==file)throw Error('Owner-only staging file required: '+path.basename(file));
 return fs.readFileSync(file);
}
function writePrivateAtomic(file,contents){
 const temporary=file+'.'+process.pid+'.'+crypto.randomUUID();
 const fd=fs.openSync(temporary,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);
 try{
  try{fs.writeFileSync(fd,contents);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  fs.renameSync(temporary,file);
 }finally{try{fs.unlinkSync(temporary);}catch(error){if(error.code!=='ENOENT')throw error;}}
}
function ownerDirectory(directory,create=false){
 if(create){try{fs.mkdirSync(directory,{mode:0o700});}catch(error){if(error.code!=='EEXIST')throw error;}}
 const s=fs.lstatSync(directory);
 if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==process.getuid()||(s.mode&0o077)||fs.realpathSync(directory)!==directory)throw Error('Owner-only Staging directory required: '+path.basename(directory));
 return directory;
}
// A slot's server keeps its own lock, engine bundle and cache, but signs sessions and
// identifies to devices with the original installation keys, so a release switch never
// invalidates sessions or device trust. Keys are copied owner-only, never regenerated.
function slotServerState(state,slot,config,port){
 ownerDirectory(path.join(state,'server-slots'),true);
 const directory=ownerDirectory(slotStateDirectory(state,slot),true);
 const original=privateBytes(path.join(state,'server','installation-keys.json'));
 const keys=path.join(directory,'installation-keys.json');
 if(fs.existsSync(keys)){if(!privateBytes(keys).equals(original))throw Error('Staging slot installation keys differ from the original installation');}
 else writePrivateAtomic(keys,original);
 const configFile=path.join(directory,'serverconfig.json');
 writePrivateAtomic(configFile,JSON.stringify({...config,port}));
 return {directory,configFile};
}
// Which slots the gateway pool admits. Missing pool: none (legacy topology).
function admittedSlots(state){
 let pool;
 try{pool=JSON.parse(privateBytes(upstreamsPath(state)).toString('utf8'));}catch(error){if(error.code==='ENOENT')return new Set();throw error;}
 return new Set((Array.isArray(pool?.clients)?pool.clients:[]).filter(client=>client?.enabled===true&&SLOTS.includes(client.id)&&
  client.origin==='http://127.0.0.1:'+SLOT_PORTS[client.id].front).map(client=>client.id));
}
function manifestAt(directory){
 const manifest=JSON.parse(fs.readFileSync(path.join(directory,'manifest.json'),'utf8'));
 if(manifest.version!==2||manifest.engine!=='@aglit-ai/server'||manifest.qualificationOnly!==true||manifest.licenseMode!=='unlicensed-local-login-ledger'||JSON.stringify(manifest.services)!==JSON.stringify(['public-api','notification-capabilities'])||manifest.origin!==ORIGIN||!/^([a-f0-9]{40})$/.test(manifest.sourceSha)||!manifest.files||typeof manifest.files!=='object')throw Error('Source-bound staging manifest required');
 // Existing manifests keep their original source ref after the branch rename.
 if(manifest.sourceMode!==undefined&&(manifest.sourceMode==='integrated-master'?manifest.sourceRef!=='refs/heads/master':manifest.sourceMode!=='qualification-ref'||!(['refs/heads/dev-swarm','refs/heads/dev'].includes(manifest.sourceRef)||/^refs\/heads\/review\/[a-z0-9][a-z0-9._-]*$/.test(manifest.sourceRef||''))))throw Error('Invalid staging source admission');
 for(const [name,hash]of Object.entries(manifest.files)){
  if(name.startsWith('/')||name.split('/').some(s=>!s||s==='.'||s==='..')||!/^[a-f0-9]{64}$/.test(hash))throw Error('Invalid staging artifact path or hash');
  const file=path.join(directory,name),s=fs.lstatSync(file);
  if(!s.isFile()||s.isSymbolicLink()||fs.realpathSync(file)!==file||digest(file)!==hash)throw Error('Staging artifact integrity failed: '+name);
 }
 const actual=[];
 function inventory(dir){for(const e of fs.readdirSync(dir,{withFileTypes:true})){
  const file=path.join(dir,e.name);if(e.isDirectory()&&!e.isSymbolicLink())inventory(file);
  else if(e.isFile()&&!e.isSymbolicLink())actual.push(path.relative(directory,file).split(path.sep).join('/'));
  else throw Error('Staging artifact contains a link or special file');
 }}
 inventory(directory);
 if(actual.filter(n=>n!=='manifest.json').sort().join('\n')!==Object.keys(manifest.files).sort().join('\n'))throw Error('Staging artifact has untracked files');
 return manifest;
}
function freePort(port){return new Promise((resolve,reject)=>{const probe=net.createServer();probe.once('error',reject);probe.listen(port,'127.0.0.1',()=>probe.close(resolve));});}
function readyPort(port,child){return new Promise((resolve,reject)=>{
 const deadline=Date.now()+45000;
 function check(){
  if(child.exitCode!==null||child.signalCode)return reject(Error('Staging server exited before readiness'));
  const socket=net.connect({host:'127.0.0.1',port});
  socket.once('connect',()=>{socket.destroy();resolve();});
  socket.once('error',()=>{socket.destroy();if(Date.now()>=deadline)reject(Error('Staging server readiness timed out'));else setTimeout(check,250);});
  socket.setTimeout(1000,()=>socket.destroy(Error('Readiness timeout')));
 }check();
});}

// Only manifest-admitted, content-hashed JS/CSS receive immutable caching or gzip.
const {createAssetResponder,resolveStaticFile:resolveSharedStaticFile,proxyRequest}=require(fs.existsSync(path.join(__dirname,'http-front.cjs'))?'./http-front.cjs':'../../packages/server/src/http-front.cjs');



function retainedSlot(state,previousSlot,mime){
 const directory=path.join(state,'releases',previousSlot);
 const installation=path.join(state,'server-install-'+previousSlot);
 let artifact;
 try{
  const receipt=privateJson(path.join(installation,'installation.json'));
  if(receipt.version!==1||receipt.qualificationOnly!==true||fs.realpathSync(directory)!==directory)return null;
  const manifestFile=path.join(directory,'manifest.json');
  if(fs.realpathSync(manifestFile)!==manifestFile)return null;
  const manifest=fs.readFileSync(manifestFile);
  if(crypto.createHash('sha256').update(manifest).digest('hex')!==receipt.artifactSha256)return null;
  artifact=JSON.parse(manifest);
  if(artifact.sourceSha!==receipt.sourceSha||!artifact.files)return null;
 }catch{return null;}
 return {directory,artifact,sendAsset:createAssetResponder(directory,artifact,mime)};
}
// Content-hashed Console chunks outlive their release. Each installation copies them
// into an owner-only archive (by file name, with the manifest sha256), so a page loaded
// many deploys ago can still open lazily loaded screens after its slot was replaced.
// Entries no release has carried for ASSET_ARCHIVE_TTL_MS are pruned at install.
const ASSET_ARCHIVE_TTL_MS=7*24*3600000;
const ARCHIVED_NAME=/^[A-Za-z0-9_-]{8}\.(?:js|css)$/;
const assetArchiveDirectory=state=>path.join(state,'asset-archive');
function readAssetArchiveIndex(state){
 try{
  const index=privateJson(path.join(assetArchiveDirectory(state),'index.json'));
  if(index&&index.version===1&&index.files&&typeof index.files==='object')return index;
 }catch{}
 return {version:1,files:{}};
}
function archiveReleaseAssets(state,directory,now=Date.now()){
 const archive=ownerDirectory(assetArchiveDirectory(state),true);
 const manifest=manifestAt(directory),index=readAssetArchiveIndex(state);
 let added=0,conflicts=0,pruned=0;
 for(const [file,hash] of Object.entries(manifest.files)){
  const name=file.startsWith('assets/assets/')?file.slice('assets/assets/'.length):'';
  if(!ARCHIVED_NAME.test(name))continue;
  const entry=index.files[name],target=path.join(archive,name);
  // A name is immutable: never replace archived bytes with different content.
  if(entry&&entry.sha256!==hash){conflicts++;continue;}
  if(entry&&fs.existsSync(target)){entry.seenAt=now;continue;}
  const bytes=fs.readFileSync(path.join(directory,file));
  if(crypto.createHash('sha256').update(bytes).digest('hex')!==hash)throw Error('Release asset differs from its manifest: '+name);
  writePrivateAtomic(target,bytes);
  index.files[name]={sha256:hash,seenAt:now};added++;
 }
 const expired=Object.keys(index.files).filter(name=>!(now-index.files[name].seenAt<=ASSET_ARCHIVE_TTL_MS));
 for(const name of expired)delete index.files[name];
 // Publish the smaller index before deleting files; a reader never trusts a missing file.
 writePrivateAtomic(path.join(archive,'index.json'),JSON.stringify(index));
 for(const name of expired){if(ARCHIVED_NAME.test(name)){fs.rmSync(path.join(archive,name),{force:true});pruned++;}}
 return {added,conflicts,pruned,total:Object.keys(index.files).length};
}
// Pages loaded from an earlier release still request its content-hashed chunks.
// Serve them from any other installed slot whose audited manifest names them, then
// from the asset archive. Every byte is checked against its recorded sha256.
function createRetainedAssetResponder(state,slot,mime){
 const retained=SLOTS.filter(other=>other!==slot).map(other=>retainedSlot(state,other,mime)).filter(Boolean);
 const archive=assetArchiveDirectory(state),archived={files:Object.create(null)};
 const sendArchived=createAssetResponder(archive,archived,mime);
 let indexReadAt=0;
 function archivedHash(file){
  if(Date.now()-indexReadAt>5000){
   indexReadAt=Date.now();
   const files=Object.create(null);
   for(const [name,entry] of Object.entries(readAssetArchiveIndex(state).files))
    if(ARCHIVED_NAME.test(name)&&/^[a-f0-9]{64}$/.test(entry?.sha256||''))files['assets/assets/'+name]=entry.sha256;
   archived.files=files;
  }
  return archived.files[file];
 }
 async function verifiedBytes(absolute,hash){
  try{
   const stat=await fs.promises.lstat(absolute);
   if(!stat.isFile()||stat.size>8*1024*1024||await fs.promises.realpath(absolute)!==absolute)return null;
   const bytes=await fs.promises.readFile(absolute);
   return bytes.length<=8*1024*1024&&crypto.createHash('sha256').update(bytes).digest('hex')===hash?bytes:null;
  }catch{return null;} // The next installation can replace a retired slot.
 }
 return async function sendRetained(req,res,pathname){
  if(!['GET','HEAD'].includes(req.method)||!/^\/remote-access\/assets\/[A-Za-z0-9_-]{8}\.(?:js|css)$/.test(pathname))return false;
  // Same mapping as resolveStaticFile: /remote-access/<p> is the artifact's assets/<p>.
  const file='assets/'+pathname.slice('/remote-access/'.length);
  const archivedFile=archivedHash(file);
  if(archivedFile){
   const bytes=await verifiedBytes(path.join(archive,path.basename(file)),archivedFile);
   if(bytes){await sendArchived(req,res,file,bytes);return true;}
  }
  for(const {directory,artifact,sendAsset} of retained){
   const hash=artifact.files[file];
   if(!hash)continue;
   const bytes=await verifiedBytes(path.join(directory,file),hash);
   if(!bytes)continue;
   await sendAsset(req,res,file,bytes);
   return true;
  }
  return false;
 };
}

// Reliability: bounded server memory, a short graceful drain and a census that
// keeps the Staging host dedicated. See docs/development/environment-reliability.md.
const SERVER_RSS_LIMIT_MB=Number(process.env.AGLIT_STAGING_SERVER_RSS_LIMIT_MB)||3072;
const MEMORY_SAMPLE_MS=60000,HOST_CENSUS_MS=5*60000,HOST_CENSUS_MIN_MS=30000;
// The installed LaunchAgent allows 15 seconds for request drain and engine shutdown.
const DRAIN_MS=2500,CHILD_EXIT_MS=8000;
const HEAVY_FOREIGN_MB=512,FOREIGN_TOTAL_MB=4096,SWAP_DEGRADED_MB=4096,MEMORY_FREE_DEGRADED_PERCENT=15;
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function log(message){console.log(new Date().toISOString()+' '+message);}
function warn(message){console.error(new Date().toISOString()+' '+message);}
// The server CLI holds an exclusive state lock and removes it when it exits. A server
// killed after its stop deadline (memory recycle, launchd timeout) leaves the lock
// behind, and every later start refuses it. Reclaim it only when its recorded owner no
// longer runs a server for this state directory.
function reclaimStaleServerLock(directory){
 const file=path.join(directory,'server.lock');
 let bytes;
 try{bytes=privateBytes(file);}catch(error){if(error.code==='ENOENT')return;throw error;}
 const owner=JSON.parse(bytes.toString('utf8'));
 if(!Number.isInteger(owner?.pid)||owner.pid<=0||typeof owner.nonce!=='string')throw Error('Unrecognized Staging server lock');
 const holder=processTable().find(row=>row.pid===owner.pid);
 if(holder&&holder.args.includes('--state-dir '+directory))return;
 if(!fs.readFileSync(file).equals(bytes))return;
 fs.unlinkSync(file);
 log('Reclaimed Staging server lock left by exited server '+owner.pid);
}
function processTable(){
 const out=execFileSync('/bin/ps',['-axo','pid=,ppid=,uid=,rss=,args='],{encoding:'utf8',timeout:5000,maxBuffer:16<<20});
 const rows=[];
 for(const line of out.split('\n')){
  const m=line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/);
  if(m)rows.push({pid:+m[1],ppid:+m[2],uid:+m[3],rssMb:Math.round(+m[4]/1024),args:m[5]});
 }
 return rows;
}
function descendants(rows,root){
 const out=new Set([root]);let grew=true;
 while(grew){grew=false;for(const r of rows)if(!out.has(r.pid)&&out.has(r.ppid)){out.add(r.pid);grew=true;}}
 return out;
}
function treeRssMb(rows,root){const tree=descendants(rows,root);return rows.filter(r=>tree.has(r.pid)).reduce((sum,r)=>sum+r.rssMb,0);}
// Processes that belong on the dedicated Staging host besides this service tree.
const STAGING_HOST_ALLOWED=[/\/\.aglit-ai\/staging\//,/\/Aglit Computer Use \(Staging\)\//,/\/\.aglit-ai\/development\/private-dev-access\//,/stripe-listener/];
// Development work that must run elsewhere (it caused the Nov 2026 Milly swap exhaustion).
const DEV_WORKLOAD=/\/Projects\/|\/folder-sync\/|scripts\/dev\/dev\.js|\bvite\b|\bmetro\b|electron-vite|qwen/i;
const DEV_AGENT=/^ai\.aglit\.(?:dev\.|development\.|local-development)/;
function hostCensus(servicePid,childPid,limitMb){
 const rows=processTable(),uid=process.getuid(),service=descendants(rows,servicePid);
 const foreign=rows.filter(r=>r.uid===uid&&!service.has(r.pid)&&!STAGING_HOST_ALLOWED.some(p=>p.test(r.args)));
 const devWorkloads=foreign.filter(r=>DEV_WORKLOAD.test(r.args));
 const heavy=foreign.filter(r=>r.rssMb>=HEAVY_FOREIGN_MB);
 let devAgents=[];
 try{devAgents=execFileSync('/bin/launchctl',['list'],{encoding:'utf8',timeout:5000}).split('\n').map(l=>l.trim().split(/\s+/)).filter(c=>c.length===3&&c[0]!=='-'&&DEV_AGENT.test(c[2])).map(c=>c[2]);}catch{}
 let swapUsedMb=0,swapTotalMb=0,memoryFreePercent=null;
 try{const s=execFileSync('/usr/sbin/sysctl',['-n','vm.swapusage'],{encoding:'utf8',timeout:5000});swapTotalMb=Math.round(+(s.match(/total = ([\d.]+)M/)||[])[1]||0);swapUsedMb=Math.round(+(s.match(/used = ([\d.]+)M/)||[])[1]||0);}catch{}
 try{memoryFreePercent=Number(execFileSync('/usr/sbin/sysctl',['-n','kern.memorystatus_level'],{encoding:'utf8',timeout:5000}).trim());}catch{}
 const serverRssMb=childPid?treeRssMb(rows,childPid):0;
 const foreignRssMb=foreign.reduce((sum,r)=>sum+r.rssMb,0);
 const reasons=[];
 if(serverRssMb>=limitMb*0.8)reasons.push('server-memory-near-limit');
 if(swapUsedMb>=SWAP_DEGRADED_MB)reasons.push('swap');
 if(memoryFreePercent!==null&&memoryFreePercent<MEMORY_FREE_DEGRADED_PERCENT)reasons.push('memory-pressure');
 if(devWorkloads.length)reasons.push('development-workload-on-staging-host');
 if(devAgents.length)reasons.push('development-launch-agent-on-staging-host');
 if(heavy.length||foreignRssMb>=FOREIGN_TOTAL_MB)reasons.push('foreign-memory');
 const name=r=>path.basename(r.args.split(' ')[0]);
 return {
  summary:{status:reasons.length?'degraded':'healthy',reasons,serverRssMb,swapUsedMb,swapTotalMb,memoryFreePercent,foreignRssMb,foreignHeavyCount:heavy.length,developmentWorkloadCount:devWorkloads.length,developmentAgentCount:devAgents.length},
  // Names stay in the owner-only local log, never in the HTTP response.
  detail:[...new Set([...heavy,...devWorkloads].map(r=>`${name(r)}[${r.pid}] ${r.rssMb}MB`)),...devAgents.map(l=>'agent '+l)],
 };
}

function resolveStaticFile(artifact,pathname,req){return resolveSharedStaticFile(artifact,pathname,req,ORIGIN);}
function proxyStagingRequest(req,res,headers,port=LEGACY_PORTS.server){return proxyRequest(req,res,headers,port);}

function requireOpenOrangeNode(version=process.versions.node){
 // Older Node24 AbortSignal finalizers scan the entire dependent-signal set,
 // blocking OpenOrange's event loop under request fan-out. Use the fixed LTS line.
 const match=/^(\d+)\.(\d+)\.(\d+)$/.exec(String(version));
 if(!match||match.slice(1).some(value=>!Number.isSafeInteger(Number(value)))||
  Number(match[1])!==24||Number(match[2])<16)
  throw Error('Staging OpenOrange requires a qualified Node.js 24 LTS runtime at version 24.16.0 or newer');
 return version;
}
async function start(directory,state=path.join(os.homedir(),'.aglit-ai/staging'),{blueGreen=false}={}){
 if(process.platform!=='darwin')throw Error('Initial staging host requires its original macOS launchd session');
 directory=fs.realpathSync(directory);state=path.resolve(state);
 const s=fs.lstatSync(state);
 if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==process.getuid()||(s.mode&0o077)||fs.realpathSync(state)!==state)throw Error('Owner-only staging state required');
 const serverRuntime=stagingServerRuntime(state);
 if(serverRuntime==='open-orange')requireOpenOrangeNode();
 const host=privateJson(path.join(state,'host.json'));
 const uuid=execFileSync('/usr/sbin/ioreg',['-rd1','-c','IOPlatformExpertDevice'],{encoding:'utf8',timeout:10000}).match(/"IOPlatformUUID"\s*=\s*"([A-F0-9-]+)"/)?.[1];
 if(host.version!==1||host.hardwareUuid!==uuid||host.port!==ALIAS_PORT)throw Error('Original staging host and front loopback port required');
 const artifact=manifestAt(directory),artifactSha256=digest(path.join(directory,'manifest.json'));
 const slot=path.basename(directory);
 if(!(blueGreen?SLOTS:['a','b']).includes(slot)||path.dirname(directory)!==path.join(state,'releases'))throw Error('Fixed original staging release slot required');
 const ports=blueGreen?SLOT_PORTS[slot]:LEGACY_PORTS;
 // A retired slot restarted by launchd after a crash or reboot stays retired.
 if(blueGreen&&fs.existsSync(drainingMarker(state,slot))&&!admittedSlots(state).has(slot)){
  log('Staging slot '+slot+' is retired; not starting');
  return null;
 }
 const install=path.join(state,'server-install-'+slot);
 const installStat=fs.lstatSync(install);
 if(!installStat.isDirectory()||installStat.isSymbolicLink()||installStat.uid!==process.getuid()||installStat.mode&0o077||fs.realpathSync(install)!==install)throw Error('Canonical owner-only installed server directory required');
 const receipt=privateJson(path.join(install,'installation.json'));
 if(receipt.version!==1||receipt.sourceSha!==artifact.sourceSha||receipt.artifactSha256!==artifactSha256||receipt.packageSha256!==digest(path.join(directory,'server.tgz'))||receipt.qualificationOnly!==true)throw Error('Audited installed qualification package receipt required');
 const packageRoot=path.join(install,'node_modules/@aglit-ai/server');
 if(fs.realpathSync(packageRoot)!==packageRoot)throw Error('Original installed server package required');
 if(!receipt.packageFiles||typeof receipt.packageFiles!=='object'||Array.isArray(receipt.packageFiles)||!Object.keys(receipt.packageFiles).length||!/^[a-f0-9]{64}$/.test(receipt.lockSha256||''))throw Error('Audited installed package inventory required');
 const lockFile=path.join(install,'package-lock.json'),lockStat=fs.lstatSync(lockFile);
 if(!lockStat.isFile()||lockStat.isSymbolicLink()||fs.realpathSync(lockFile)!==lockFile||digest(lockFile)!==receipt.lockSha256)throw Error('Installed dependency lock differs from receipt');
 for(const [name,hash]of Object.entries(receipt.packageFiles)){
  if(name.startsWith('/')||name.includes('\\')||name.split('/').some(part=>!part||part==='.'||part==='..')||!/^[a-f0-9]{64}$/.test(hash))throw Error('Invalid installed package inventory');
  const file=path.join(packageRoot,name),stat=fs.lstatSync(file);
  if(!stat.isFile()||stat.isSymbolicLink()||fs.realpathSync(file)!==file||digest(file)!==hash)throw Error('Installed server package differs from audited archive');
 }
 for(const required of ['package.json','dist/cli.cjs','dist/runtime.cjs','dist/worker.js','dist/bindings.json'])if(!receipt.packageFiles[required])throw Error('Installed server inventory incomplete');
 const pkg=JSON.parse(fs.readFileSync(path.join(packageRoot,'package.json'),'utf8'));
 if(pkg.name!=='@aglit-ai/server'||pkg.bin?.['aglit-server']!=='dist/cli.cjs')throw Error('Installed enterprise server CLI required');
 const cli=path.join(packageRoot,'dist/cli.cjs');
 const cliStat=fs.lstatSync(cli);
 if(!cliStat.isFile()||cliStat.isSymbolicLink()||fs.realpathSync(cli)!==cli)throw Error('Original regular server CLI required');
 const configFile=path.join(state,'serverconfig.json'),config=privateJson(configFile);
 if(config.publicOrigin!==ORIGIN||config.port!==LEGACY_PORTS.server||config.loginReporting!==undefined)throw Error('Private staging server origin/port and local-only unlicensed reporting required');
 const authFile=path.join(state,'auth.env'),authStat=fs.lstatSync(authFile);
 if(!authStat.isFile()||authStat.isSymbolicLink()||authStat.nlink!==1||authStat.uid!==process.getuid()||authStat.mode&0o077||fs.realpathSync(authFile)!==authFile)throw Error('Private installed server secrets required');
 if(receipt.serverRuntime!==serverRuntime)throw Error('Installed Staging runtime differs from its persistent store');
 const sharedEngine=readSharedEngine(state);
 if(sharedEngine&&serverRuntime!=='open-orange')throw Error('Shared Staging requires OpenOrange');
 if((receipt.sharedEngineSha256??null)!==(sharedEngine?.sha256??null))throw Error('Installed Staging shared engine differs from its receipt');
 const serverState=blueGreen?slotServerState(state,slot,config,ports.server):{directory:path.join(state,'server'),configFile};
 const binPath=path.dirname(installedOpenOrange(install))+':';
 await freePort(ports.server); // Refuse adoption of an unrelated existing listener.
 function spawnServer(){
  reclaimStaleServerLock(serverState.directory);
  return spawn(process.execPath,[cli,'start','--open-orange','--api-only','--config',serverState.configFile,'--state-dir',serverState.directory,'--secrets-file',authFile],{
   cwd:install,env:{...sharedEngine?.environment,PATH:binPath+path.dirname(process.execPath)+':/opt/homebrew/bin:/usr/bin:/bin',LANG:'en_US.UTF-8',TZ:'UTC',NO_COLOR:'1',
     AGLIT_DEVICE_TRANSPORT_PROVIDER:process.env.AGLIT_DEVICE_TRANSPORT_PROVIDER??'tailscale',
     ...(process.env.AGLIT_TAILSCALE_DOMAIN ? {AGLIT_TAILSCALE_DOMAIN:process.env.AGLIT_TAILSCALE_DOMAIN} : {})},stdio:['ignore','inherit','inherit'],windowsHide:true,
  });
 }
 let stopping=false,recycling=false,server,alias=null,draining=null,child,inflight=0,recycles=0,lastRecycleAt=null,overLimitSamples=0;
 let census=null,censusAt=0,lastCensusStatus='healthy',lastDegradedLogAt=0;
 const startedAt=Date.now(),connections=new Set(),upgraded=new Set(),timers=[];
 function watchChild(current){
  current.once('error',()=>{if(current===child&&!recycling)stop();});
  current.once('exit',(code,signal)=>{if(current!==child||stopping||recycling)return;warn(`Staging server exited unexpectedly (${signal||code})`);stop();process.exitCode=1;});
 }
 // Stop the server CLI and anything it started, so its port is free for the next start.
 async function stopChild(current){
  if(!current||current.exitCode!==null||current.signalCode)return;
  let tree=[];try{tree=[...descendants(processTable(),current.pid)];}catch{}
  const exited=new Promise(resolve=>current.once('exit',resolve));
  current.kill('SIGTERM');
  if(await Promise.race([exited.then(()=>true),sleep(CHILD_EXIT_MS).then(()=>false)]))return;
  for(const pid of tree.reverse()){try{process.kill(pid,'SIGKILL');}catch{}}
  await Promise.race([exited,sleep(500)]);
 }
 function stop(){
  if(stopping)return;stopping=true;for(const t of timers)clearInterval(t);
  server?.close();alias?.close();for(const socket of connections)socket.destroy();child?.kill('SIGTERM');
 }
 // launchd SIGTERM (deploy kickstart, logout): stop accepting, let in-flight
 // requests finish briefly, then stop the server tree before exiting.
 async function shutdown(signal){
  if(stopping)return;stopping=true;for(const t of timers)clearInterval(t);
  log(`Staging service draining after ${signal} (${inflight} in flight)`);
  server?.close();server?.closeIdleConnections?.();alias?.close();alias?.closeIdleConnections?.();
  for(const socket of upgraded)socket.destroy();
  const deadline=Date.now()+DRAIN_MS;
  while(inflight>0&&Date.now()<deadline)await sleep(50);
  for(const socket of connections)socket.destroy();
  await stopChild(child);
  log('Staging service stopped');
  process.exit(process.exitCode??0);
 }
 // Replace only the server process; the front keeps serving the renderer and
 // returns 503 + Retry-After for API calls during the swap.
 async function recycle(reason){
  if(stopping||recycling)return;
  recycling=true;recycles++;lastRecycleAt=new Date().toISOString();
  warn(`Recycling staging server: ${reason}`);
  const began=Date.now();
  try{
   for(const socket of upgraded)socket.destroy();
   await stopChild(child);
   const deadline=Date.now()+10000;
   for(;;){try{await freePort(ports.server);break;}catch(error){if(Date.now()>deadline)throw error;await sleep(200);}}
   if(stopping)return;
   child=spawnServer();watchChild(child);
   await readyPort(ports.server,child);
   log(`Staging server recycled in ${Date.now()-began}ms`);
  }catch(error){warn('Staging server recycle failed: '+error.message);recycling=false;stop();process.exitCode=1;return;}
  recycling=false;overLimitSamples=0;
 }
 function refreshCensus(force){
  if(!force&&census&&Date.now()-censusAt<HOST_CENSUS_MIN_MS)return census;
  try{
   const result=hostCensus(process.pid,child?.pid,SERVER_RSS_LIMIT_MB);
   census=result.summary;censusAt=Date.now();
   const repeat=census.status==='degraded'&&force&&Date.now()-lastDegradedLogAt>=3600000;
   if(census.status==='degraded'&&(repeat||census.status!==lastCensusStatus))lastDegradedLogAt=Date.now();
   if(census.status!==lastCensusStatus||repeat)warn(`Staging host ${census.status}: ${census.reasons.join(', ')||'ok'}${result.detail.length?' — '+result.detail.join('; '):''}`);
   lastCensusStatus=census.status;
  }catch(error){warn('Staging host census failed: '+error.message);}
  return census;
 }
 function sampleMemory(){
  if(stopping||recycling||!child?.pid)return;
  let rss=0;try{rss=treeRssMb(processTable(),child.pid);}catch{return;}
  overLimitSamples=rss>=SERVER_RSS_LIMIT_MB?overLimitSamples+1:0;
  // Two consecutive samples avoid recycling on a transient spike.
  if(overLimitSamples>=2)recycle(`server tree ${rss}MB >= ${SERVER_RSS_LIMIT_MB}MB`);
 }
 child=spawnServer();watchChild(child);
 try{await readyPort(ports.server,child);}catch(error){stop();throw error;}
 const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.ico':'image/x-icon','.woff':'font/woff','.woff2':'font/woff2','.ttf':'font/ttf','.wasm':'application/wasm','.mp4':'video/mp4','.webm':'video/webm','.txt':'text/plain; charset=utf-8'};
 function requestPath(req){
  if(typeof req.url!=='string'||!req.url.startsWith('/')||req.url.startsWith('//'))throw Error('Invalid staging request target');
  const raw=decodeURIComponent(req.url.split('?')[0]);
  if(raw.includes('\\')||raw.includes('\0')||raw.split('/').some(p=>p==='.'||p==='..'))throw Error('Invalid staging path');
  if(!['staging.aglit.ai','staging.aglit.ai:443','127.0.0.1:'+ALIAS_PORT,'127.0.0.1:'+ports.front].includes(String(req.headers.host||'').toLowerCase()))throw Error('Staging request host differs');
  return new URL(req.url,ORIGIN).pathname;
 }
 function proxyHeaders(req){
  const headers={...req.headers,host:'staging.aglit.ai','x-forwarded-host':'staging.aglit.ai','x-forwarded-proto':'https'};
  delete headers.forwarded;delete headers['x-forwarded-port'];return headers;
 }
 const sendAsset=createAssetResponder(directory,artifact,mime);
 const sendRetained=createRetainedAssetResponder(state,slot,mime);
 // Per-minute request accounting by route shape (identifiers removed, no query or
 // body), so Staging load can be attributed to its callers' routes. Long-lived
 // streams are counted when they close.
 const requestStats=new Map();
 const modelRelayStatuses=new Map();
 let modelRelayDisconnects=0;
 let modelRelayWindowStartedAt=new Date();
 function countRequest(method,pathname,status,ms){
  const route=method+' '+String(pathname).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi,':id')
   .replace(/rdw-[A-Za-z0-9-]+/g,':rdw').replace(/[0-9a-f]{16,}/gi,':hex').replace(/[0-9]{3,}/g,':n').slice(0,120);
  let entry=requestStats.get(route);
  if(!entry){if(requestStats.size>=500)return;entry={count:0,ms:0,max:0,errors:0,errorStatuses:new Map()};requestStats.set(route,entry);}
  entry.count++;entry.ms+=ms;entry.max=Math.max(entry.max,ms);
  if(status>=400){
   entry.errors++;
   entry.errorStatuses.set(status,(entry.errorStatuses.get(status)||0)+1);
  }
 }
 function logRequestStats(){
  const windowEndedAt=new Date();
  log('Staging model relay/min '+JSON.stringify({
   startedAt:modelRelayWindowStartedAt.toISOString(),endedAt:windowEndedAt.toISOString(),
   sourceSha:artifact.sourceSha,slot,draining:draining!==null,
   statuses:Object.fromEntries(modelRelayStatuses),
   disconnects:modelRelayDisconnects,
  }));
  modelRelayWindowStartedAt=windowEndedAt;
  modelRelayStatuses.clear();
  modelRelayDisconnects=0;
  if(!requestStats.size)return;
  const rows=[...requestStats].sort((a,b)=>b[1].count-a[1].count),total=rows.reduce((sum,[,v])=>sum+v.count,0);
  log('Staging requests/min '+total+': '+rows.slice(0,20).map(([route,v])=>{
   const statuses=[...v.errorStatuses].sort((a,b)=>a[0]-b[0]).map(([status,count])=>status+'='+count).join(',');
   return route+' x'+v.count+' avg'+Math.round(v.ms/v.count)+'ms max'+v.max+'ms'+(v.errors?' err'+v.errors+' ('+statuses+')':'');
  }).join(' | '));
  requestStats.clear();
 }
 const handleRequest=async(req,res)=>{
  try{
   const pathname=requestPath(req);
   if(req.method==='POST'&&pathname==='/remote-access/api/models/responses'){
    res.once('close',()=>{
     if(!res.writableFinished){modelRelayDisconnects++;return;}
     const status=res.statusCode;
     modelRelayStatuses.set(status,(modelRelayStatuses.get(status)||0)+1);
    });
   }
   if(pathname==='/__aglit_staging_revision'&&['GET','HEAD'].includes(req.method)){
    res.writeHead(200,{'content-type':'application/json','cache-control':'no-store'});res.end(req.method==='HEAD'?undefined:JSON.stringify({version:2,nodeVersion:process.versions.node,apiOnly:receipt.apiOnly,nativeEnvironmentDefault:process.env.AGLIT_DEVICE_TRANSPORT_PROVIDER===undefined&&process.env.AGLIT_TAILSCALE_DOMAIN===undefined,origin:ORIGIN,sourceSha:artifact.sourceSha,sourceMode:artifact.sourceMode||'integrated-master',sourceRef:artifact.sourceRef||'refs/heads/master',artifactSha256,engine:artifact.engine,serverRuntime,qualificationOnly:true,licenseMode:artifact.licenseMode,services:artifact.services,...(blueGreen?{slot,draining:draining!==null}:{})}));return;
   }
   if(pathname==='/__aglit_staging_host'&&['GET','HEAD'].includes(req.method)){
    const host=refreshCensus(false)||{status:'unknown',reasons:['census-unavailable']};
    const body={version:1,origin:ORIGIN,sourceSha:artifact.sourceSha,checkedAt:censusAt?new Date(censusAt).toISOString():null,serviceUptimeSeconds:Math.round((Date.now()-startedAt)/1000),
     server:{state:recycling?'recycling':'running',rssLimitMb:SERVER_RSS_LIMIT_MB,recycles,lastRecycleAt},...host};
    res.writeHead(200,{'content-type':'application/json','cache-control':'no-store'});res.end(req.method==='HEAD'?undefined:JSON.stringify(body));return;
   }
   const file=resolveStaticFile(artifact,pathname,req);
   if(file){await sendAsset(req,res,file);return;}
   if(sendRetained&&await sendRetained(req,res,pathname))return;
   if(recycling||stopping){res.writeHead(503,{'cache-control':'no-store','retry-after':'5'});res.end('Staging server restarting');return;}
   inflight++;let counted=true;const began=Date.now();
   res.once('close',()=>{if(counted){counted=false;inflight--;countRequest(req.method,pathname,res.statusCode,Date.now()-began);}});
   proxyStagingRequest(req,res,proxyHeaders(req),ports.server);
  }catch{res.writeHead(400,{'cache-control':'no-store'});res.end('Invalid staging request');}
 };
 const trackConnection=socket=>{connections.add(socket);socket.once('close',()=>connections.delete(socket));};
 const handleUpgrade=(req,socket,head)=>{
  socket.on('error',()=>socket.destroy());
  if(recycling||stopping){socket.end('HTTP/1.1 503 Service Unavailable\r\nRetry-After: 5\r\nConnection: close\r\n\r\n');return;}
  upgraded.add(socket);socket.once('close',()=>upgraded.delete(socket));
  try{
   requestPath(req);
   const upstream=http.request({host:'127.0.0.1',port:ports.server,path:req.url,method:'GET',headers:proxyHeaders(req)});
   upstream.once('upgrade',(response,remote,remoteHead)=>{
    remote.on('error',()=>socket.destroy());
    socket.once('close',()=>remote.destroy());
    if(socket.destroyed){remote.destroy();return;}
    const lines=[`HTTP/1.1 ${response.statusCode} ${response.statusMessage}`];
    for(let i=0;i<response.rawHeaders.length;i+=2)lines.push(response.rawHeaders[i]+': '+response.rawHeaders[i+1]);
    socket.write(lines.join('\r\n')+'\r\n\r\n');if(remoteHead.length)socket.write(remoteHead);if(head.length)remote.write(head);
    remote.pipe(socket);socket.pipe(remote);
   });
   upstream.once('response',response=>{response.on('error',()=>socket.destroy());response.resume();socket.end(`HTTP/1.1 ${response.statusCode||502} Rejected\r\nConnection: close\r\n\r\n`);});
   upstream.once('error',()=>socket.destroy());socket.once('close',()=>upstream.destroy());upstream.end();
  }catch{socket.destroy();}
 };
 const createFront=()=>{const front=http.createServer(handleRequest);front.on('connection',trackConnection);front.on('upgrade',handleUpgrade);return front;};
 server=createFront();
 try{await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(ports.front,'127.0.0.1',resolve);});}catch(error){stop();throw error;}
 for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>{shutdown(signal).catch(error=>{warn('Staging drain failed: '+error.message);process.exit(1);});});
 timers.push(setInterval(logRequestStats,60000),setInterval(sampleMemory,MEMORY_SAMPLE_MS),setInterval(()=>refreshCensus(true),HOST_CENSUS_MS));
 if(blueGreen){
  // The admitted slot claims the stable local port once the previous holder released
  // it; a slot that leaves admission releases it at once. Its open connections stay.
  let claiming=false,idleSince=null;
  const claimAlias=()=>{
   if(alias||claiming||stopping||draining)return;
   claiming=true;
   const candidate=createFront();
   candidate.once('error',()=>{claiming=false;candidate.close();});
   candidate.listen(ALIAS_PORT,'127.0.0.1',()=>{
    claiming=false;
    if(stopping||draining){candidate.close();return;}
    alias=candidate;log('Staging slot '+slot+' holds local port '+ALIAS_PORT);
   });
  };
  const releaseAlias=()=>{
   if(!alias)return;
   const released=alias;alias=null;
   released.close();released.closeIdleConnections?.();
   log('Staging slot '+slot+' released local port '+ALIAS_PORT);
  };
  // A live CLI can lose its loopback listener without exiting. Only consecutive
  // connection refusals on the admitted slot count, never slow HTTP or a 5xx.
  let refused=0,probe=null,nextProbe=0;
  function checkListener(){
   if(recycling||stopping||draining!==null){refused=0;return;}
   if(probe||Date.now()<nextProbe)return;
   nextProbe=Date.now()+5000;
   const owner=child,socket=probe=net.connect({host:'127.0.0.1',port:ports.server});
   socket.once('close',()=>{probe=null;});
   socket.once('connect',()=>{refused=0;socket.destroy();});
   socket.setTimeout(1000,()=>{refused=0;socket.destroy();});
   socket.once('error',error=>{
    if(error.code!=='ECONNREFUSED'||owner!==child||recycling||stopping||draining!==null){refused=0;return;}
    if(++refused<3)return;
    refused=0;
    try{if(admittedSlots(state).has(slot))void recycle('loopback listener refused three consecutive connections');}
    catch(error){warn('Staging slot admission unreadable: '+error.message);}
   });
  }
  const supervise=()=>{
   if(stopping)return;
   let marked=false,admitted=false;
   try{marked=fs.existsSync(drainingMarker(state,slot));admitted=admittedSlots(state).has(slot);}catch(error){warn('Staging slot admission unreadable: '+error.message);return;}
   if(!admitted)refused=0;
   if(marked&&!admitted){
    if(draining===null){
     draining=Date.now();
     log(`Staging slot ${slot} left admission; keeping ${inflight} request(s), ${upgraded.size} socket(s) and ${connections.size} connection(s) until they close`);
    }
    releaseAlias();
    const now=Date.now();
    // Idle means no proxied request, WebSocket or open connection (assets included).
    idleSince=inflight===0&&upgraded.size===0&&connections.size===0?(idleSince??now):null;
    const expired=now-draining>=MAX_DRAIN_MS;
    if(expired||idleSince!==null&&now-idleSince>=IDLE_RETIRE_MS&&now-draining>=DRAIN_SETTLE_MS){
     log(`Staging slot ${slot} retiring after ${Math.round((now-draining)/1000)}s`+(expired?` (bound reached with ${inflight} request(s) and ${upgraded.size} socket(s))`:' (idle)'));
     // Exit 0: launchd (KeepAlive SuccessfulExit=false) does not restart a retired slot.
     process.exitCode=0;
     shutdown('retirement').catch(error=>{warn('Staging drain failed: '+error.message);process.exit(1);});
    }
    return;
   }
   if(draining!==null){draining=null;idleSince=null;log('Staging slot '+slot+' re-admitted');}
   if(admitted){claimAlias();checkListener();}
  };
  timers.push(setInterval(supervise,1000));
  supervise();
 }
 for(const t of timers)t.unref();
 log('Staging qualification renderer and installed enterprise server ready: '+artifact.sourceSha+(blueGreen?' (slot '+slot+' on '+ports.front+')':''));
 refreshCensus(true);
 return {server,get child(){return child;},stop,shutdown,recycle};
}
module.exports={start,requireOpenOrangeNode,hostCensus,descendants,treeRssMb,manifestAt,privateJson,privateBytes,writePrivateAtomic,digest,createAssetResponder,createRetainedAssetResponder,archiveReleaseAssets,assetArchiveDirectory,resolveStaticFile,proxyStagingRequest,stagingServerRuntime,installedOpenOrange,admittedSlots,
 OPEN_ORANGE_VERSION,ORIGIN,SLOTS,SLOT_PORTS,LEGACY_PORTS,ALIAS_PORT,slotLabel,upstreamsPath,slotStateDirectory,drainingMarker};
if(require.main===module){
 const args=process.argv.slice(2),blueGreen=args[1]==='--blue-green';
 if(args.length>(blueGreen?2:1)||args[1]!==undefined&&!blueGreen){console.error('Usage: runtime.cjs [RELEASE] [--blue-green]');process.exitCode=1;}
 else start(args[0]||path.join(os.homedir(),'.aglit-ai/staging/current'),undefined,{blueGreen}).catch(error=>{console.error(error.message);process.exitCode=1;});
}
