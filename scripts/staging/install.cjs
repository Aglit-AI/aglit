#!/usr/bin/env node
'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {execFileSync}=require('node:child_process');
const https=require('node:https');
const {manifestAt,privateJson,ORIGIN,digest,
 stagingServerRuntime,installedOpenOrange,OPEN_ORANGE_VERSION}=require('./runtime.cjs');
const {readSharedEngine}=require('./open-orange.cjs');
const state=path.join(os.homedir(),'.aglit-ai/staging');
const ingressLabel='ai.aglit.staging.tls-gateway';
const ingressDrainFile=path.join(state,'ingress-maintenance');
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
 const migrate=args.length===3&&args[2]==='--migrate-primary';
 const plan=migrate?require('./cutover-plan.cjs').readCutoverPlan(state):null;
 if(migrate&&(serverRuntime!=='miniflare'||sharedEngine||plan.candidateSourceSha!==artifact.sourceSha))
  throw Error('Approved first Staging OpenOrange artifact required');
 const useOpenOrange=serverRuntime==='open-orange'||migrate;
 if(args.length!==2&&!apiOnly&&!migrate)throw Error('Explicit original transfer owner and binding digest required');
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
 if(useOpenOrange){
  packageJson.dependencies={'open-orange':OPEN_ORANGE_VERSION};
  fs.copyFileSync(path.join(next,'open-orange-package-lock.json'),path.join(installRoot,'package-lock.json'),fs.constants.COPYFILE_EXCL);
 }
 fs.writeFileSync(path.join(installRoot,'package.json'),JSON.stringify(packageJson),{mode:0o600});
 const npm=path.join(path.dirname(process.execPath),'npm');
 const userConfig=path.join(installRoot,'user.npmrc'),globalConfig=path.join(installRoot,'global.npmrc');
 fs.writeFileSync(userConfig,'',{mode:0o600});fs.writeFileSync(globalConfig,'',{mode:0o600});
 const environment={HOME:os.homedir(),PATH:path.dirname(process.execPath)+':/opt/homebrew/bin:/usr/bin:/bin',NPM_CONFIG_USERCONFIG:userConfig,NPM_CONFIG_GLOBALCONFIG:globalConfig,NPM_CONFIG_CACHE:path.join(os.homedir(),'.npm'),NO_COLOR:'1'};
 execFileSync(npm,['install','--prefer-offline','--ignore-scripts','--no-audit','--no-fund','--package-lock=true',path.join(next,'server.tgz'),...(useOpenOrange?['open-orange@'+OPEN_ORANGE_VERSION]:[])],{cwd:installRoot,env:environment,stdio:'inherit',timeout:600000});
 if(useOpenOrange)installedOpenOrange(installRoot);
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
  execFileSync(process.execPath,[cli,'check',...(runtime==='open-orange'?['--open-orange']:[]),'--probe-auth','--config',path.join(state,'serverconfig.json'),'--state-dir',path.join(state,'server'),'--secrets-file',path.join(state,'auth.env')],{cwd:installRoot,env:{...environment,...engine?.environment},stdio:'inherit',timeout:60000});
  if(runtime!==stagingServerRuntime(state) || (engine?.sha256??null)!==(readSharedEngine(state)?.sha256??null))
   throw Error('Staging storage changed during candidate verification');
  fs.writeFileSync(path.join(installRoot,'installation.json'),JSON.stringify({...installation,serverRuntime:runtime,sharedEngineSha256:engine?.sha256??null}),{mode:0o600,flag:'wx'});
 }
 if(!migrate)verifyStorageAndSeal(serverRuntime,sharedEngine);
 else execFileSync(process.execPath,[cli,'check','--open-orange','--probe-auth','--config',path.join(state,'serverconfig.json'),'--state-dir',path.join(state,'server'),'--secrets-file',path.join(state,'auth.env')],{cwd:installRoot,env:environment,stdio:'inherit',timeout:60000});

 const gatewayFile=path.join(os.homedir(),'.aglit-ai/development/private-dev-access/gateway.json');
 const gateway=apiOnly?null:privateJson(gatewayFile);
 if(gateway&&gateway.stagingPort!==host.port)throw Error('Staging ingress target differs from the original renderer port');
 const ingress=apiOnly?null:ingressRelease({domain,cli,configFile:gatewayFile,lock,install:installRoot,environment});
 const label='ai.aglit.staging.api',plist=path.join(os.homedir(),'Library/LaunchAgents',label+'.plist');
 if(migrate){
  const binding={owner:args[0],bindingSha256:args[1],previousSourceSha:plan.previousSourceSha,
    previousArtifactSha256:plan.previousArtifactSha256,candidateSourceSha:artifact.sourceSha,candidateArtifactSha256:artifactSha256};
  await require('./cutover-primary.cjs').executePrimary({state,plan,binding,custody,gateway,previous,next,current,ingress,
   verifyStorageAndSeal,switchSlot,stopApi:async()=>{if(agentIsLoaded(domain,label))await unloadAgent(domain,label);},
   startApi:()=>run(['bootstrap',domain,plist]),
   checkReady:async()=>{if(!await completeWhenReady(host.port,artifact.sourceSha,artifactSha256,async()=>{},'open-orange'))
    throw Error('Staging OpenOrange API did not serve its installed release');},
   checkPublic:(source,hash,runtime)=>waitForIngress(gateway.tlsPort,source,hash,runtime)});
  console.log('Staging OpenOrange migration completed for '+artifact.sourceSha);
  return;
 }
 switchSlot(current,previous,next);
 try {
  atomicAgentPlist(plist,`<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>Label</key><string>${label}</string><key>ProgramArguments</key><array><string>${xml(process.execPath)}</string><string>${xml(path.join(current,'runtime.cjs'))}</string><string>${xml(current)}</string></array><key>RunAtLoad</key><true/><key>KeepAlive</key><true/><key>ThrottleInterval</key><integer>10</integer><key>ExitTimeOut</key><integer>15</integer><key>StandardOutPath</key><string>${xml(path.join(state,'api.log'))}</string><key>StandardErrorPath</key><string>${xml(path.join(state,'api-error.log'))}</string></dict></plist>`);
  if (agentIsLoaded(domain,label)) run(['kickstart','-k',domain+'/'+label]);
  else run(['bootstrap',domain,plist]);
  const ready=await completeWhenReady(host.port,artifact.sourceSha,artifactSha256,async()=>{
   if(ingress){
    await ingress.activate();
    await waitForIngress(gateway.tlsPort,artifact.sourceSha,artifactSha256,serverRuntime);
   }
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
  try {await ingress?.rollback();} catch {failures.push('TLS ingress');}
  if (failures.length)
   throw Error(error.message+'; could not restore '+failures.join(' and ')+'; preserved the candidate lease for inspection');
  throw Error(error.message+'; preserved the candidate lease for inspection'+(previous?' and restored the prior release':''));
 }
 const intake=path.join(state,'incoming','transfers',args[0]);
 if(__dirname===path.join(intake,'artifact')){
  try{fs.rmSync(intake,{recursive:true});}
  catch(error){console.warn('Could not retire installed Staging intake: '+error.code);}
 }
 console.log('Staging activated '+artifact.sourceSha+(apiOnly?' as a drained API client; shared ingress preserved':' with its packaged TLS ingress')+'; candidate lease remains held for acceptance');
}
module.exports={completeWhenReady};
if(require.main===module)install().catch(e=>{console.error(e.message);process.exitCode=1;});
