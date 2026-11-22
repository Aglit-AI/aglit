#!/usr/bin/env node
'use strict';
// Device-local compiled artifacts only: no source watcher, cloud account or deploy path.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),http=require('node:http');
const net=require('node:net');
const {spawn,execFileSync}=require('node:child_process');
const {readSharedEngine}=require('./open-orange.cjs');
const ORIGIN='https://staging.aglit.ai';
const OPEN_ORANGE_VERSION='1.0.3';
// Blue/green: each release slot owns its loopback ports and server state, so the next
// release starts beside the serving one and the TLS ingress pool moves traffic between
// them. 58987 stays the stable local front: the active slot holds it as an alias for
// local consumers (Stripe test listener, operator probes). Legacy single-service
// installs keep 58987/58988 and the original server state.
const LEGACY_PORTS={front:58987,server:58988};
const SLOT_PORTS={a:{front:58977,server:58978},b:{front:58967,server:58968}};
const ALIAS_PORT=58987;
const slotLabel=slot=>'ai.aglit.staging.api.'+slot;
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
// A slot's server keeps its own lock, engine bundle and cache, but signs sessions and
// identifies to devices with the original installation keys, so a release switch never
// invalidates sessions or device trust. Keys are copied owner-only, never regenerated.
function slotServerState(state,slot,config,port){
 const root=path.join(state,'server-slots'),directory=path.join(root,slot);
 for(const entry of [root,directory]){
  try{fs.mkdirSync(entry,{mode:0o700});}catch(error){if(error.code!=='EEXIST')throw error;}
  const s=fs.lstatSync(entry);
  if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==process.getuid()||(s.mode&0o077)||fs.realpathSync(entry)!==entry)throw Error('Owner-only Staging slot state required');
 }
 const original=privateBytes(path.join(state,'server','installation-keys.json'));
 const keys=path.join(directory,'installation-keys.json');
 if(fs.existsSync(keys)){if(!privateBytes(keys).equals(original))throw Error('Staging slot installation keys differ from the original installation');}
 else writePrivateAtomic(keys,original);
 const configFile=path.join(directory,'serverconfig.json');
 writePrivateAtomic(configFile,JSON.stringify({...config,port}));
 return {directory,configFile};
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



function createRetainedAssetResponder(state,slot,mime){
 const previousSlot=slot==='a'?'b':'a';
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
 const sendAsset=createAssetResponder(directory,artifact,mime);
 return async function sendRetained(req,res,pathname){
  if(!['GET','HEAD'].includes(req.method)||!/^\/remote-access\/assets\/[A-Za-z0-9_-]{8}\.(?:js|css)$/.test(pathname))return false;
  const file=pathname.replace(/^\/remote-access\//,'assets/');
  const hash=artifact.files[file];
  if(!hash)return false;
  const absolute=path.join(directory,file);
  let bytes;
  try{
   const stat=await fs.promises.lstat(absolute);
   if(!stat.isFile()||stat.size>8*1024*1024||await fs.promises.realpath(absolute)!==absolute)return false;
   bytes=await fs.promises.readFile(absolute);
  }catch{return false;} // The next installation can replace the retired slot.
  if(bytes.length>8*1024*1024||crypto.createHash('sha256').update(bytes).digest('hex')!==hash)return false;
  await sendAsset(req,res,file,bytes);
  return true;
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
function proxyStagingRequest(req,res,headers,port=58988){return proxyRequest(req,res,headers,port);}

async function start(directory,state=path.join(os.homedir(),'.aglit-ai/staging'),{blueGreen=false}={}){
 if(process.platform!=='darwin')throw Error('Initial staging host requires its original macOS launchd session');
 directory=fs.realpathSync(directory);state=path.resolve(state);
 const s=fs.lstatSync(state);
 if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==process.getuid()||(s.mode&0o077)||fs.realpathSync(state)!==state)throw Error('Owner-only staging state required');
 const serverRuntime=stagingServerRuntime(state);
 const host=privateJson(path.join(state,'host.json'));
 const uuid=execFileSync('/usr/sbin/ioreg',['-rd1','-c','IOPlatformExpertDevice'],{encoding:'utf8',timeout:10000}).match(/"IOPlatformUUID"\s*=\s*"([A-F0-9-]+)"/)?.[1];
 if(host.version!==1||host.hardwareUuid!==uuid||host.port!==58987)throw Error('Original staging host and front loopback port required');
 const artifact=manifestAt(directory),artifactSha256=digest(path.join(directory,'manifest.json'));
 const slot=path.basename(directory);
 if(!['a','b'].includes(slot)||path.dirname(directory)!==path.join(state,'releases'))throw Error('Fixed original staging release slot required');
 const ports=blueGreen?SLOT_PORTS[slot]:LEGACY_PORTS;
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
 if(config.publicOrigin!==ORIGIN||config.port!==58988||config.loginReporting!==undefined)throw Error('Private staging server origin/port and local-only unlicensed reporting required');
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
  return spawn(process.execPath,[cli,'start','--open-orange','--api-only','--config',serverState.configFile,'--state-dir',serverState.directory,'--secrets-file',authFile],{
   cwd:install,env:{...sharedEngine?.environment,PATH:binPath+path.dirname(process.execPath)+':/opt/homebrew/bin:/usr/bin:/bin',LANG:'en_US.UTF-8',TZ:'UTC',NO_COLOR:'1',
     AGLIT_DEVICE_TRANSPORT_PROVIDER:process.env.AGLIT_DEVICE_TRANSPORT_PROVIDER??'tailscale',
     ...(process.env.AGLIT_TAILSCALE_DOMAIN ? {AGLIT_TAILSCALE_DOMAIN:process.env.AGLIT_TAILSCALE_DOMAIN} : {})},stdio:['ignore','inherit','inherit'],windowsHide:true,
  });
 }
 let stopping=false,recycling=false,server,alias=null,child,inflight=0,recycles=0,lastRecycleAt=null,overLimitSamples=0;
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
  if(!['staging.aglit.ai','staging.aglit.ai:443','127.0.0.1:'+ports.front,'127.0.0.1:'+ALIAS_PORT].includes(String(req.headers.host||'').toLowerCase()))throw Error('Staging request host differs');
  return new URL(req.url,ORIGIN).pathname;
 }
 function proxyHeaders(req){
  const headers={...req.headers,host:'staging.aglit.ai','x-forwarded-host':'staging.aglit.ai','x-forwarded-proto':'https'};
  delete headers.forwarded;delete headers['x-forwarded-port'];return headers;
 }
 const sendAsset=createAssetResponder(directory,artifact,mime);
 const sendRetained=createRetainedAssetResponder(state,slot,mime);
 const handleRequest=async(req,res)=>{
  try{
   const pathname=requestPath(req);
   if(pathname==='/__aglit_staging_revision'&&['GET','HEAD'].includes(req.method)){
    res.writeHead(200,{'content-type':'application/json','cache-control':'no-store'});res.end(req.method==='HEAD'?undefined:JSON.stringify({version:2,origin:ORIGIN,sourceSha:artifact.sourceSha,sourceMode:artifact.sourceMode||'integrated-master',sourceRef:artifact.sourceRef||'refs/heads/master',artifactSha256,engine:artifact.engine,serverRuntime,qualificationOnly:true,licenseMode:artifact.licenseMode,services:artifact.services}));return;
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
   inflight++;let counted=true;
   res.once('close',()=>{if(counted){counted=false;inflight--;}});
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
 if(blueGreen){
  // The installer signals SIGUSR2 once the previous slot has stopped and released the
  // stable local port. A free port (host boot, first start) is claimed immediately.
  const claimAlias=()=>{
   if(alias||stopping)return;
   const candidate=createFront();
   alias=candidate;
   candidate.once('error',error=>{
    if(alias===candidate)alias=null;
    if(error.code==='EADDRINUSE')log('Staging local port '+ALIAS_PORT+' is still held; slot '+slot+' waits for its release');
    else warn('Staging local port claim failed: '+error.message);
   });
   candidate.listen(ALIAS_PORT,'127.0.0.1',()=>log('Staging local port '+ALIAS_PORT+' now serves slot '+slot));
  };
  process.on('SIGUSR2',claimAlias);
  claimAlias();
 }
 for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>{shutdown(signal).catch(error=>{warn('Staging drain failed: '+error.message);process.exit(1);});});
 timers.push(setInterval(sampleMemory,MEMORY_SAMPLE_MS),setInterval(()=>refreshCensus(true),HOST_CENSUS_MS));
 for(const t of timers)t.unref();
 log('Staging qualification renderer and installed enterprise server ready: '+artifact.sourceSha);
 refreshCensus(true);
 return {server,get child(){return child;},stop,shutdown,recycle};
}
module.exports={start,SLOT_PORTS,ALIAS_PORT,slotLabel,writePrivateAtomic,hostCensus,descendants,treeRssMb,manifestAt,privateJson,digest,createAssetResponder,createRetainedAssetResponder,resolveStaticFile,proxyStagingRequest,stagingServerRuntime,installedOpenOrange,OPEN_ORANGE_VERSION,ORIGIN};
if(require.main===module)start(process.argv[2]||path.join(os.homedir(),'.aglit-ai/staging/current'),undefined,{blueGreen:process.argv[3]==='--blue-green'}).catch(error=>{console.error(error.message);process.exitCode=1;});
