#!/usr/bin/env node
'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {execFileSync}=require('node:child_process');
const https=require('node:https');
const {manifestAt,privateJson,ORIGIN,digest,
 stagingServerRuntime,installedOpenOrange,OPEN_ORANGE_VERSION,
 SLOT_PORTS,ALIAS_PORT,slotLabel,writePrivateAtomic}=require('./runtime.cjs');
const {readSharedEngine}=require('./open-orange.cjs');
const state=path.join(os.homedir(),'.aglit-ai/staging');
const ingressLabel='ai.aglit.staging.tls-gateway';
const ingressDrainFile=path.join(state,'ingress-maintenance');
const gatewayFile=path.join(os.homedir(),'.aglit-ai/development/private-dev-access/gateway.json');
// Blue/green: the TLS ingress admits the release slots listed here and re-reads this
// file on its own, so a release switch never restarts the gateway.
const upstreamsFile=path.join(state,'upstreams.json');
const legacyLabel='ai.aglit.staging.api';
// The gateway re-reads the pool at most every 2s, after health probes of up to 1.5s.
const POOL_RELOAD_MS=6000;
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const agentPlist=label=>path.join(os.homedir(),'Library/LaunchAgents',label+'.plist');
const xml=value=>String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
function run(args){return execFileSync('/bin/launchctl',args,{stdio:'pipe',timeout:15000});}

function agentIsLoaded(domain, label) {
 try {
  run(['print', domain+'/'+label]);
  return true;
 } catch(error) {
  if (error.status === 113) return false;
  throw error;
 }
}

async function unloadAgent(domain,label) {
 run(['bootout',domain+'/'+label]);
 // bootout can return while launchd is still waiting for the old process.
 // The label remains reserved until launchd removes the original job.
 const deadline=Date.now()+12000;
 while (agentIsLoaded(domain,label)) {
  if (Date.now() >= deadline) throw Error('Staging service removal not confirmed: '+label);
  await new Promise(resolve=>setTimeout(resolve,200));
 }
}

function atomicAgentPlist(file, contents) {
 const temporary=file+'.'+process.pid+'.next';
 const fd=fs.openSync(temporary,'wx',0o600);
 try {
  try {
   fs.writeFileSync(fd,contents);
   fs.fsyncSync(fd);
  } finally {
   fs.closeSync(fd);
  }
  execFileSync('/usr/bin/plutil', ['-lint', temporary], {stdio:'pipe', timeout:5000});
  fs.renameSync(temporary, file);
 } finally {
  if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
 }
}

function ingressRelease({domain, cli, configFile, lock, install, environment}) {
 const plist=path.join(os.homedir(), 'Library/LaunchAgents', ingressLabel+'.plist');
 let previous=null;
 try {
  const stat=fs.lstatSync(plist);
  if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid() ||
      stat.mode & 0o077 || fs.realpathSync(plist) !== plist)
   throw Error('Original owner-only Staging ingress service required');
  const label=execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print :Label', plist],
    {encoding:'utf8', timeout:5000}).trim();
  if (label !== ingressLabel) throw Error('Original Staging ingress label differs');
  previous=fs.readFileSync(plist);
 } catch(error) {
  if (error.code !== 'ENOENT') throw error;
 }
 const wasLoaded=agentIsLoaded(domain, ingressLabel);
 if (wasLoaded && !previous) throw Error('Loaded Staging ingress service has no original configuration');
 const ingressArgs=[cli,'ingress','--config',configFile,'--drain-file',ingressDrainFile];
 execFileSync(process.execPath, [...ingressArgs,'--check'],
  {cwd:install, env:environment, stdio:'inherit', timeout:15000});

 if (previous) fs.writeFileSync(path.join(lock,'ingress.previous.plist'), previous, {mode:0o600, flag:'wx'});
 const programArgs=[process.execPath,...ingressArgs]
  .map(value=>'<string>'+xml(value)+'</string>').join('');
 const contents=`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${ingressLabel}</string>
<key>ProgramArguments</key><array>${programArgs}</array>
<key>RunAtLoad</key><true/><key>KeepAlive</key><true/>
<key>ThrottleInterval</key><integer>10</integer>
<key>StandardOutPath</key><string>${xml(path.join(state,'ingress.log'))}</string>
<key>StandardErrorPath</key><string>${xml(path.join(state,'ingress-error.log'))}</string>
</dict></plist>`;
 let changed=false;
 return {
  async activate() {
   changed=true;
   if (wasLoaded) await unloadAgent(domain,ingressLabel);
   atomicAgentPlist(plist,contents);
   run(['bootstrap',domain,plist]);
  },
  async rollback() {
   if (!changed) return;
   if (agentIsLoaded(domain,ingressLabel)) await unloadAgent(domain,ingressLabel);
   if (previous) atomicAgentPlist(plist,previous);
   else if (fs.existsSync(plist)) fs.unlinkSync(plist);
   if (wasLoaded) run(['bootstrap',domain,plist]);
  },
 };
}

function readIngress(port, hostname, requestPath) {
 return new Promise((resolve,reject)=>{
  const request=https.get({host:'127.0.0.1',port,servername:hostname,path:requestPath,
   headers:{Host:hostname},signal:AbortSignal.timeout(2000),agent:false},response=>{
   if (response.statusCode !== 200) {
    response.resume();
    reject(Error('Staging ingress probe did not return HTTP 200'));
    return;
   }
   response.setEncoding('utf8');
   response.on('error',reject);
   let body='';
   response.on('data',chunk=>{
    body+=chunk;
    if (body.length > 8192) response.destroy(Error('Staging ingress probe response too large'));
   });
   response.on('end',()=>resolve(body));
  });
  request.on('error',reject);
 });
}

async function waitForIngress(port, sourceSha, artifactSha256, serverRuntime) {
 const deadline=Date.now()+15000;
 while (Date.now() < deadline) {
  try {
   const [revision]=await Promise.all([
    readIngress(port,new URL(ORIGIN).hostname,'/__aglit_staging_revision'),
    readIngress(port,'console.'+new URL(ORIGIN).hostname,'/health'),
   ]);
   const served=JSON.parse(revision);
   if (served.serverRuntime === serverRuntime && served.sourceSha === sourceSha && served.artifactSha256 === artifactSha256) return;
  } catch {/* launchd may still be starting the original listener. */}
  await new Promise(resolve=>setTimeout(resolve,500));
 }
 throw Error('Packaged Staging ingress did not serve the candidate on both TLS authorities');
}
async function completeWhenReady(port,sourceSha,artifactSha256,complete,serverRuntime='open-orange'){
 const deadline=Date.now()+30000;
 while(Date.now()<deadline){
  let ready=false;
  try{const response=await fetch('http://127.0.0.1:'+port+'/__aglit_staging_revision',{signal:AbortSignal.timeout(2000)});const result=await response.json();
   ready=response.ok&&result.serverRuntime===serverRuntime&&result.sourceSha===sourceSha&&result.artifactSha256===artifactSha256;
  }catch{/* Only health transport/response failures are retryable here. */}
  if(ready){await complete();return true;}
  await new Promise(resolve=>setTimeout(resolve,500));
 }
 return false;
}

function apiPlist(label, release, extra=[]) {
 const programArgs=[process.execPath,path.join(release,'runtime.cjs'),release,...extra]
  .map(value=>'<string>'+xml(value)+'</string>').join('');
 return `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>Label</key><string>${label}</string><key>ProgramArguments</key><array>${programArgs}</array><key>RunAtLoad</key><true/><key>KeepAlive</key><true/><key>ThrottleInterval</key><integer>10</integer><key>ExitTimeOut</key><integer>15</integer><key>StandardOutPath</key><string>${xml(path.join(state,'api.log'))}</string><key>StandardErrorPath</key><string>${xml(path.join(state,'api-error.log'))}</string></dict></plist>`;
}

function readPool() {
 try {
  const pool=privateJson(upstreamsFile);
  const clients=Object.fromEntries((pool.clients||[]).map(client=>[client.id,client]));
  for (const slot of ['a','b'])
   if (clients[slot]?.origin!=='http://127.0.0.1:'+SLOT_PORTS[slot].front)
    throw Error('Staging ingress pool differs from the release slots');
  if (pool.version!==1||pool.clients.length!==2) throw Error('Staging ingress pool differs from the release slots');
  return {a:clients.a.enabled===true,b:clients.b.enabled===true};
 } catch(error) {
  if (error.code==='ENOENT') return null;
  throw error;
 }
}
function writePool(enabled) {
 writePrivateAtomic(upstreamsFile,JSON.stringify({version:1,clients:['a','b'].map(id=>
  ({id,enabled:enabled[id]===true,origin:'http://127.0.0.1:'+SLOT_PORTS[id].front}))}));
}

// One-time migration: the gateway leaves the per-slot installation it was started from,
// so later releases can replace either slot while the gateway keeps running.
function stageIngressInstall(installRoot, revision) {
 const target=path.join(state,'ingress-install'),staged=target+'.next',retired=target+'.previous';
 for (const entry of [staged,retired]) if (fs.existsSync(entry)) {
  if (fs.realpathSync(entry)!==entry) throw Error('Original Staging ingress installation required');
  fs.rmSync(entry,{recursive:true});
 }
 fs.cpSync(installRoot,staged,{recursive:true,verbatimSymlinks:true,errorOnExist:true});
 const hadTarget=fs.existsSync(target);
 if (hadTarget) fs.renameSync(target,retired);
 fs.renameSync(staged,target);
 writePrivateAtomic(path.join(target,'ingress-revision'),revision);
 return {
  directory:target,
  cli:path.join(target,'node_modules/@aglit-ai/server/dist/cli.cjs'),
  rollback() {
   fs.rmSync(target,{recursive:true,force:true});
   if (hadTarget) fs.renameSync(retired,target);
  },
  commit() { if (hadTarget) fs.rmSync(retired,{recursive:true,force:true}); },
 };
}

// Release this installer's own client drain (also one the ingress never acknowledged).
// The ingress re-admits the client on its next 500ms check.
function releaseDrain(client, token) {
 let saved;
 try { saved=privateJson(upstreamsFile+'.drain'); }
 catch(error) { if (error.code==='ENOENT') return; throw error; }
 if (saved.client!==client||(token&&saved.token!==token)) throw Error('Staging ingress drain is owned by another operation');
 fs.rmSync(upstreamsFile+'.drain.ready',{force:true});
 fs.unlinkSync(upstreamsFile+'.drain');
}

async function waitForLocalPort(sourceSha, artifactSha256) {
 const deadline=Date.now()+15000;
 while (Date.now()<deadline) {
  try {
   const response=await fetch('http://127.0.0.1:'+ALIAS_PORT+'/__aglit_staging_revision',{signal:AbortSignal.timeout(2000)});
   const result=await response.json();
   if (response.ok&&result.sourceSha===sourceSha&&result.artifactSha256===artifactSha256) return true;
  } catch {/* The previous slot may still be releasing the port. */}
  await sleep(500);
 }
 return false;
}

// Candidate preparation may install and audit a package while the original still
// serves traffic. Only the activation stage is allowed to publish its slot.
function switchSlot(current, expected, destination) {
 const temporary=current+'.next';
 try {
  fs.lstatSync(temporary);
  throw Error('Unfinished Staging activation requires inspection');
 } catch(error) { if(error.code!=='ENOENT')throw error; }
 let hasCurrent=true;
 try {fs.lstatSync(current);} catch(error) {
  if(error.code!=='ENOENT')throw error;
  hasCurrent=false;
 }
 const active=hasCurrent?fs.realpathSync(current):null;
 if(active!==expected)throw Error('Staging slot changed before activation');
 fs.symlinkSync(destination,temporary);
 fs.renameSync(temporary,current);
}
async function install(){
 if(process.platform!=='darwin')throw Error('Original macOS staging host required');
 const host=privateJson(path.join(state,'host.json'));
 const uuid=execFileSync('/usr/sbin/ioreg',['-rd1','-c','IOPlatformExpertDevice'],{encoding:'utf8'}).match(/"IOPlatformUUID" = "([A-F0-9-]+)"/)?.[1];
 if(host.hardwareUuid!==uuid)throw Error('Staging target original hardware identity differs');
 // A future migration transaction owns this fence. A routine rollout must
 // neither replace the gateway nor infer that the old writer may resume.
 try {
  fs.lstatSync(ingressDrainFile);
  throw Error('Staging ingress maintenance is active; routine activation refused');
 } catch(error) { if(error.code!=='ENOENT')throw error; }
 const sharedEngine=readSharedEngine(state);
 const serverRuntime=stagingServerRuntime(state);

 const artifact=manifestAt(__dirname);
 const args=process.argv.slice(2);
 const apiOnly=args.length===3&&args[2]==='--api-only';
 if(args.length!==2&&!apiOnly)throw Error('Explicit original transfer owner and binding digest required');
 if(apiOnly&&!sharedEngine)throw Error('API-only rolling activation requires the private shared engine');
 const custody=require('./transfer-custody.cjs').createCustody();
 custody.claim(state,args[0],args[1],artifact.sourceSha,digest(path.join(__dirname,'manifest.json')));
 const current=path.join(state,'current'),slots=path.join(state,'releases');
 fs.mkdirSync(slots,{recursive:true,mode:0o700});
 const lock=path.join(state,'candidate.lock');
 // Exclusive creation keeps the deployed candidate reserved until acceptance
 // closes its lease. Never archive or replace another candidate implicitly.
 custody.candidate(state,args[0],args[1]);
 fs.writeFileSync(path.join(lock,'owner.json'),JSON.stringify({version:1,sourceSha:artifact.sourceSha,artifactSha256:digest(path.join(__dirname,'manifest.json')),transferOwner:args[0],createdAt:new Date().toISOString()}),{mode:0o600});
 const previous=fs.existsSync(current)?fs.realpathSync(current):null;
 const next=path.join(slots,previous===path.join(slots,'a')?'b':'a');
 const installRoot=path.join(state,'server-install-'+path.basename(next));
 const domain=`gui/${process.getuid()}`;
 if (agentIsLoaded(domain,ingressLabel) &&
     run(['print',domain+'/'+ingressLabel]).includes(installRoot+path.sep))
  throw Error('The expected inactive server slot is still owned by Staging ingress');
 const nextLabel=slotLabel(path.basename(next));
 if (agentIsLoaded(domain,nextLabel)) {
  // Only a slot the ingress no longer admits may be stopped and replaced.
  if (apiOnly||readPool()?.[path.basename(next)]!==false)
   throw Error('The expected inactive Staging slot is still serving');
  await unloadAgent(domain,nextLabel);
 }
 if (apiOnly&&['a','b'].some(slot=>agentIsLoaded(domain,slotLabel(slot))))
  throw Error('Blue/green Staging host: activate without --api-only');
 if(fs.existsSync(next)){
  if(fs.realpathSync(next)!==next||path.dirname(next)!==slots)throw Error('Original inactive staging slot required');
  fs.rmSync(next,{recursive:true});
 }
 fs.cpSync(__dirname,next,{recursive:true,errorOnExist:true});manifestAt(next);
 if(fs.existsSync(installRoot)){
  if(fs.realpathSync(installRoot)!==installRoot||path.dirname(installRoot)!==state)throw Error('Original inactive server installation required');
  fs.rmSync(installRoot,{recursive:true});
 }
 fs.mkdirSync(installRoot,{mode:0o700});
 const packageJson={name:'aglit-staging-server-install',version:'1.0.0',private:true};
 packageJson.dependencies={'open-orange':OPEN_ORANGE_VERSION};
 fs.copyFileSync(path.join(next,'open-orange-package-lock.json'),path.join(installRoot,'package-lock.json'),fs.constants.COPYFILE_EXCL);
 fs.writeFileSync(path.join(installRoot,'package.json'),JSON.stringify(packageJson),{mode:0o600});
 const npm=path.join(path.dirname(process.execPath),'npm');
 const userConfig=path.join(installRoot,'user.npmrc'),globalConfig=path.join(installRoot,'global.npmrc');
 fs.writeFileSync(userConfig,'',{mode:0o600});fs.writeFileSync(globalConfig,'',{mode:0o600});
 const environment={HOME:os.homedir(),PATH:path.dirname(process.execPath)+':/opt/homebrew/bin:/usr/bin:/bin',NPM_CONFIG_USERCONFIG:userConfig,NPM_CONFIG_GLOBALCONFIG:globalConfig,NPM_CONFIG_CACHE:path.join(os.homedir(),'.npm'),NO_COLOR:'1'};
 execFileSync(npm,['install','--prefer-offline','--ignore-scripts','--no-audit','--no-fund','--package-lock=true',path.join(next,'server.tgz'),'open-orange@'+OPEN_ORANGE_VERSION],{cwd:installRoot,env:environment,stdio:'inherit',timeout:600000});
 installedOpenOrange(installRoot);
 const installed=path.join(installRoot,'node_modules/@aglit-ai/server');
 if(fs.realpathSync(installed)!==installed||JSON.parse(fs.readFileSync(path.join(installed,'package.json'),'utf8')).name!=='@aglit-ai/server')throw Error('Actual installed server package required');
 const members=execFileSync('/usr/bin/tar',['-tzf',path.join(next,'server.tgz')],{encoding:'utf8',maxBuffer:1024*1024}).trim().split('\n');
 const packageFiles={};
 for(const member of members){
  if(!member.startsWith('package/')||member.split('/').some(part=>!part||part==='.'||part==='..'))throw Error('Audited regular package member required');
  const relative=member.slice('package/'.length);if(packageFiles[relative])throw Error('Duplicate package member');
  const file=path.join(installed,relative),stat=fs.lstatSync(file);
  if(!stat.isFile()||stat.isSymbolicLink()||fs.realpathSync(file)!==file)throw Error('Original regular installed package file required');
  const expected=require('node:crypto').createHash('sha256').update(execFileSync('/usr/bin/tar',['-xOzf',path.join(next,'server.tgz'),member],{maxBuffer:128*1024*1024})).digest('hex');
  if(digest(file)!==expected)throw Error('Installed server bytes differ from audited archive');packageFiles[relative]=expected;
 }
 const classification=JSON.parse(fs.readFileSync(path.join(installed,'dist/build-classification.json'),'utf8'));
 if(classification.qualificationOnly!==true)throw Error('Nonpublished staging qualification package required');
 const cli=path.join(installed,'dist/cli.cjs');
 const artifactSha256=digest(path.join(next,'manifest.json'));
 const installation={version:1,sourceSha:artifact.sourceSha,artifactSha256,packageSha256:digest(path.join(next,'server.tgz')),lockSha256:digest(path.join(installRoot,'package-lock.json')),packageFiles,qualificationOnly:true};
 function verifyStorageAndSeal(runtime, engine) {
  if(runtime!==stagingServerRuntime(state) || (engine?.sha256??null)!==(readSharedEngine(state)?.sha256??null))
   throw Error('Staging storage changed before candidate verification');
  execFileSync(process.execPath,[cli,'check','--open-orange','--probe-auth','--config',path.join(state,'serverconfig.json'),'--state-dir',path.join(state,'server'),'--secrets-file',path.join(state,'auth.env')],{cwd:installRoot,env:{...environment,...engine?.environment},stdio:'inherit',timeout:60000});
  if(runtime!==stagingServerRuntime(state) || (engine?.sha256??null)!==(readSharedEngine(state)?.sha256??null))
   throw Error('Staging storage changed during candidate verification');
  fs.writeFileSync(path.join(installRoot,'installation.json'),JSON.stringify({...installation,serverRuntime:runtime,sharedEngineSha256:engine?.sha256??null}),{mode:0o600,flag:'wx'});
 }
 verifyStorageAndSeal(serverRuntime,sharedEngine);

 if(apiOnly)await activateApiClient({domain,host,artifact,artifactSha256,serverRuntime,custody,args,current,previous,next});
 else await activateBlueGreen({domain,host,artifact,artifactSha256,serverRuntime,custody,args,current,previous,next,cli,lock,installRoot,environment});
 const intake=path.join(state,'incoming','transfers',args[0]);
 if(__dirname===path.join(intake,'artifact')){
  try{fs.rmSync(intake,{recursive:true});}
  catch(error){console.warn('Could not retire installed Staging intake: '+error.code);}
 }
 console.log('Staging activated '+artifact.sourceSha+(apiOnly?' as a drained API client; shared ingress preserved':' in slot '+path.basename(next)+' behind the running TLS ingress')+'; candidate lease remains held for acceptance');
}
// --api-only: this host is one client of a remote shared ingress that drained it first.
async function activateApiClient({domain,host,artifact,artifactSha256,serverRuntime,custody,args,current,previous,next}){
 const label=legacyLabel,plist=agentPlist(label);
 switchSlot(current,previous,next);
 try {
  atomicAgentPlist(plist,apiPlist(label,current));
  if (agentIsLoaded(domain,label)) run(['kickstart','-k',domain+'/'+label]);
  else run(['bootstrap',domain,plist]);
  const ready=await completeWhenReady(host.port,artifact.sourceSha,artifactSha256,async()=>{
   custody.complete(state,args[0],args[1],artifact.sourceSha,artifactSha256);
  },serverRuntime);
  if (!ready) throw Error('Staging candidate did not become ready');
 } catch (error) {
  const failures=[];
  try {
   if (previous) {
    switchSlot(current,next,previous);
    if (agentIsLoaded(domain,label)) run(['kickstart','-k',domain+'/'+label]);
    else run(['bootstrap',domain,plist]);
   } else {
    if (agentIsLoaded(domain,label)) run(['bootout',domain+'/'+label]);
    if (fs.realpathSync(current)===next) fs.unlinkSync(current);
   }
  } catch {failures.push('renderer/API');}
  if (failures.length)
   throw Error(error.message+'; could not restore '+failures.join(' and ')+'; preserved the candidate lease for inspection');
  throw Error(error.message+'; preserved the candidate lease for inspection'+(previous?' and restored the prior release':''));
 }
}

// Blue/green activation: the candidate slot starts beside the serving one, is admitted
// by the TLS ingress only once healthy, and the ingress drains the old slot (finite
// requests finish, streams reconnect to the candidate) before it stops. The gateway and
// every authenticated/encrypted channel are untouched; only the upstream changes.
async function activateBlueGreen({domain,host,artifact,artifactSha256,serverRuntime,custody,args,current,previous,next,cli,lock,installRoot,environment}){
 const gateway=privateJson(gatewayFile);
 if(gateway.stagingPort!==host.port||host.port!==ALIAS_PORT)throw Error('Staging ingress target differs from the original renderer port');
 if(gateway.upstreamsFile!==undefined&&gateway.upstreamsFile!==upstreamsFile)throw Error('Staging ingress admits a different upstream pool');
 const pooled=gateway.upstreamsFile===upstreamsFile;
 const slot=path.basename(next),other=slot==='a'?'b':'a';
 const label=slotLabel(slot),otherLabel=slotLabel(other),plist=agentPlist(label);
 const legacyLoaded=agentIsLoaded(domain,legacyLabel);
 if(pooled&&legacyLoaded)throw Error('Legacy Staging API still runs beside the slot pool');
 // Without the pool the gateway forwards to 58987, held by the legacy service or by the
 // other slot; either way the migration below admits the candidate and retires it.
 const previousPool=pooled?readPool():null;
 if(pooled&&!previousPool)throw Error('Staging ingress pool file is missing');
 const serving=pooled&&previousPool[other]===true;
 const ingressCli=(...flags)=>execFileSync(process.execPath,[cli,'ingress','--config',gatewayFile,...flags],
  {cwd:installRoot,env:environment,encoding:'utf8',stdio:['ignore','pipe','inherit'],timeout:45000}).trim().split('\n').pop();
 const ingressRevision=ingressCli('--revision');
 if(!/^[0-9]{1,6}$/.test(ingressRevision))throw Error('Candidate Staging ingress revision unavailable');
 let started=false,switched=false,poolChanged=false,drainToken=null,ingress=null,ingressInstall=null,previousGateway=null;
 try{
  atomicAgentPlist(plist,apiPlist(label,next,['--blue-green']));
  run(['bootstrap',domain,plist]);started=true;
  if(!await completeWhenReady(SLOT_PORTS[slot].front,artifact.sourceSha,artifactSha256,async()=>{},serverRuntime))
   throw Error('Staging candidate slot did not become ready');
  if(pooled){
   writePool({[slot]:true,[other]:serving});poolChanged=true;
   if(serving){
    // The ingress acknowledges only after it admits a healthy candidate and the
    // old slot has no requests or streams left. It never replays a write.
    drainToken=ingressCli('--drain-client',other);
    if(!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(drainToken))throw Error('Staging ingress drain was not acknowledged');
   }
  }else{
   writePool({[slot]:true,[other]:false});poolChanged=true;
   ingressInstall=stageIngressInstall(installRoot,ingressRevision);
   previousGateway=fs.readFileSync(gatewayFile);
   writePrivateAtomic(gatewayFile,JSON.stringify({...gateway,upstreamsFile}));
   ingress=ingressRelease({domain,cli:ingressInstall.cli,configFile:gatewayFile,lock,install:ingressInstall.directory,environment});
   await ingress.activate();
  }
  await waitForIngress(gateway.tlsPort,artifact.sourceSha,artifactSha256,serverRuntime);
  switchSlot(current,previous,next);switched=true;
  if(drainToken){
   writePool({[slot]:true,[other]:false});
   await sleep(POOL_RELOAD_MS);
   releaseDrain(other,drainToken);drainToken=null;
  }
 }catch(error){
  const failures=[];
  try{
   if(poolChanged&&pooled){
    // Re-admit the serving slot first, then remove the candidate from admission.
    if(serving)releaseDrain(other,drainToken);
    writePool(previousPool);
    await sleep(POOL_RELOAD_MS);
   }
  }catch{failures.push('ingress pool');}
  try{
   // The restored gateway reads its configuration when it starts.
   if(previousGateway)writePrivateAtomic(gatewayFile,previousGateway);
   if(ingress)await ingress.rollback();
   ingressInstall?.rollback();
   if(poolChanged&&!pooled)fs.unlinkSync(upstreamsFile);
  }catch{failures.push('TLS ingress');}
  try{
   if(switched&&previous)switchSlot(current,next,previous);
   else if(switched)fs.unlinkSync(current);
   if(started&&agentIsLoaded(domain,label))await unloadAgent(domain,label);
   if(started)fs.rmSync(plist,{force:true});
  }catch{failures.push('candidate slot');}
  if(failures.length)
   throw Error(error.message+'; could not restore '+failures.join(', ')+'; preserved the candidate lease for inspection');
  throw Error(error.message+'; preserved the candidate lease for inspection; the serving release was not interrupted');
 }
 // The candidate now serves all traffic. Retire the old service; a failure from here on
 // leaves the new release serving and is reported instead of rolled back.
 custody.complete(state,args[0],args[1],artifact.sourceSha,artifactSha256);
 for(const retired of [otherLabel,...(legacyLoaded?[legacyLabel]:[])]){
  try{
   if(agentIsLoaded(domain,retired))await unloadAgent(domain,retired);
   fs.rmSync(agentPlist(retired),{force:true});
  }catch(error){console.warn('Could not retire Staging service '+retired+': '+error.message);}
 }
 ingressInstall?.commit();
 if(pooled){
  // The gateway restarts only when its own behavior changed, never for a routine release.
  let running=null;
  try{running=fs.readFileSync(path.join(state,'ingress-install','ingress-revision'),'utf8').trim();}catch{}
  if(running!==ingressRevision){
   const update=stageIngressInstall(installRoot,ingressRevision);
   const release=ingressRelease({domain,cli:update.cli,configFile:gatewayFile,lock,install:update.directory,environment});
   try{
    await release.activate();
    await waitForIngress(gateway.tlsPort,artifact.sourceSha,artifactSha256,serverRuntime);
    update.commit();
   }catch(error){
    try{update.rollback();await release.rollback();}
    catch{console.warn('Could not restore the previous Staging gateway');}
    console.warn('Staging gateway update to revision '+ingressRevision+' failed; previous gateway kept: '+error.message);
   }
  }
 }
 try{
  run(['kill','SIGUSR2',domain+'/'+label]);
  if(!await waitForLocalPort(artifact.sourceSha,artifactSha256))console.warn('Staging local port '+ALIAS_PORT+' did not move to slot '+slot);
 }catch(error){console.warn('Could not move Staging local port '+ALIAS_PORT+': '+error.message);}
}
module.exports={completeWhenReady};
if(require.main===module)install().catch(e=>{console.error(e.message);process.exitCode=1;});
