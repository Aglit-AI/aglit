#!/usr/bin/env node
'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {execFileSync}=require('node:child_process');
const https=require('node:https');
const {manifestAt,privateJson,ORIGIN,digest,
 stagingServerRuntime,installedOpenOrange,OPEN_ORANGE_VERSION,requireOpenOrangeNode,descendants}=require('./runtime.cjs');
const {readSharedEngine}=require('./open-orange.cjs');
const state=path.join(os.homedir(),'.aglit-ai/staging');
const ingressLabel='ai.aglit.staging.tls-gateway';
const ingressDrainFile=path.join(state,'ingress-maintenance');
// The ingress runs from a content-addressed copy of the self-contained server
// CLI, not from a release slot, so a release that does not change it leaves
// the TLS listener and every open device and browser connection in place.
const ingressRuntime=path.join(state,'ingress');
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

async function unloadAgent(domain,label,{timeoutMs=12000,closed=()=>true}={}) {
 run(['bootout',domain+'/'+label]);
 // bootout can return while launchd is still waiting for the old process.
 // The label remains reserved until launchd removes the original job.
 const deadline=Date.now()+timeoutMs;
 while (agentIsLoaded(domain,label)||!closed()) {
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


function apiAgentPlist(arguments_) {
 return '<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict>'+
  '<key>Label</key><string>ai.aglit.staging.api</string><key>ProgramArguments</key><array>'+
  arguments_.map(value=>'<string>'+xml(value)+'</string>').join('')+
  '</array><key>RunAtLoad</key><true/><key>KeepAlive</key><true/><key>ThrottleInterval</key><integer>10</integer><key>ExitTimeOut</key><integer>15</integer>'+
  '<key>StandardOutPath</key><string>'+xml(path.join(state,'api.log'))+'</string>'+
  '<key>StandardErrorPath</key><string>'+xml(path.join(state,'api-error.log'))+'</string></dict></plist>';
}
function apiProcessTable() {
 const text=execFileSync('/bin/ps',['-ww','-axo','pid=,ppid=,uid=,lstart=,comm='],
  {encoding:'utf8',timeout:5000,maxBuffer:4*1024*1024,env:{...process.env,LC_ALL:'C'}});
 return text.split('\n').filter(line=>line.trim()).map(line=>{
  const match=/^\s*(\d+)\s+(\d+)\s+(-?\d+)\s+([A-Za-z]{3}\s+[A-Za-z]{3}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(.+)$/.exec(line);
  if(!match)throw Error('Original API process occurrence could not be qualified');
  return {pid:Number(match[1]),ppid:Number(match[2]),uid:Number(match[3]),
   birth:match[4].replace(/\s+/g,' '),executable:match[5].trim()};
 });
}
function loadedApiRegistration(domain,label,plist,current) {
 const text=run(['print',domain+'/'+label]).toString('utf8');
 const field=name=>{const matches=[...text.matchAll(new RegExp('^\\t'+name+' = (.+)$','gm'))];
  if(matches.length!==1)throw Error('Original loaded API registration is ambiguous');return matches[0][1].trim();};
 const section=/^\targuments = \{\r?\n([\s\S]*?)^\t\}/m.exec(text);
 const args=section?.[1].split(/\r?\n/).map(value=>value.trim()).filter(Boolean);
 if(field('path')!==plist||field('type')!=='LaunchAgent'||field('exit timeout')!=='15'||
  !args||args.length!==3||args[0]!==field('program')||!path.isAbsolute(args[0])||
  args[1]!==path.join(current,'runtime.cjs')||args[2]!==current)
  throw Error('Original loaded API role or arguments differ');
 const executable=fs.lstatSync(args[0]);
 if(!executable.isFile()||executable.isSymbolicLink()||executable.nlink!==1||
  executable.uid!==process.getuid()||(executable.mode&0o022)||fs.realpathSync(args[0])!==args[0])
  throw Error('Original loaded API executable custody differs');
 const pids=[...text.matchAll(/^\tpid = ([1-9]\d*)$/gm)];
 if(pids.length>1)throw Error('Original API process identity is ambiguous');
 const processes=[];
 if(pids.length){
  const pid=Number(pids[0][1]),rows=apiProcessTable(),root=rows.find(row=>row.pid===pid);
  if(!root||root.uid!==process.getuid()||root.executable!==args[0])
   throw Error('Original loaded API process identity differs');
  const command=execFileSync('/bin/ps',['-ww','-p',String(pid),'-o','command='],
   {encoding:'utf8',timeout:5000}).trim();
  if(command!==args.join(' '))throw Error('Original API process arguments differ from its registration');
  const tree=descendants(rows,pid);
  if(tree.size>256)throw Error('Original API process tree exceeds its qualified bound');
  for(const row of rows)if(tree.has(row.pid)){
   if(row.uid!==process.getuid())throw Error('Original API child owner differs');
   processes.push(row);
  }
 }
 return {arguments:args,processes};
}
function apiOccurrencesClosed(original) {
 const rows=apiProcessTable();
 return !original.some(prior=>rows.some(row=>row.pid===prior.pid&&row.uid===prior.uid&&
  row.birth===prior.birth&&row.executable===prior.executable));
}
function apiPortsClosed() {
 for(const port of [58987,58988]){
  try{
   const value=execFileSync('/usr/sbin/lsof',['-nP','-a','-iTCP:'+port,'-sTCP:LISTEN','-t'],
    {encoding:'utf8',timeout:5000}).trim();
   if(value)return false;
  }catch(error){if(error.status!==1)throw error;}
 }
 return true;
}
function apiRelease({domain,label,plist,current,lock}) {
 let disk=null;
 try{
  const s=fs.lstatSync(plist);
  if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.uid!==process.getuid()||
   (s.mode&0o077)||fs.realpathSync(plist)!==plist)throw Error('Original private API service required');
  const data=JSON.parse(execFileSync('/usr/bin/plutil',['-convert','json','-o','-',plist],
   {encoding:'utf8',timeout:5000}));
  const expected=['Label','ProgramArguments','RunAtLoad','KeepAlive','ThrottleInterval','ExitTimeOut','StandardOutPath','StandardErrorPath'];
  if(Object.keys(data).sort().join(',')!==expected.sort().join(',')||data.Label!==label||
   !Array.isArray(data.ProgramArguments)||data.ProgramArguments.length!==3||
   !path.isAbsolute(data.ProgramArguments[0])||data.ProgramArguments[1]!==path.join(current,'runtime.cjs')||
   data.ProgramArguments[2]!==current||data.RunAtLoad!==true||data.KeepAlive!==true||
   data.ThrottleInterval!==10||data.ExitTimeOut!==15||data.StandardOutPath!==path.join(state,'api.log')||
   data.StandardErrorPath!==path.join(state,'api-error.log'))throw Error('Original API service configuration differs');
  disk=fs.readFileSync(plist);
 }catch(error){if(error.code!=='ENOENT')throw error;}
 const wasLoaded=agentIsLoaded(domain,label);
 if(wasLoaded&&!disk)throw Error('Loaded API service has no original private registration');
 const original=wasLoaded?loadedApiRegistration(domain,label,plist,current):null;
 // A previous failed installer may have rewritten disk while launchd still uses
 // the old Node executable. Roll back the actual loaded registration, not that file.
 const previous=original?Buffer.from(apiAgentPlist(original.arguments)):disk;
 if(disk)fs.writeFileSync(path.join(lock,'api.previous.disk.plist'),disk,{mode:0o600,flag:'wx'});
 if(previous)fs.writeFileSync(path.join(lock,'api.previous.plist'),previous,{mode:0o600,flag:'wx'});
 if(original)fs.writeFileSync(path.join(lock,'api.previous.registration.json'),JSON.stringify(original),
  {mode:0o600,flag:'wx'});
 const nextArgs=[process.execPath,path.join(current,'runtime.cjs'),current];
 let shutdownRequested=false,originalClosed=false;
 async function stop(expected,retained=[]){
  let occurrences=[...retained];
  if(agentIsLoaded(domain,label)){
   const loaded=loadedApiRegistration(domain,label,plist,current);
   if(JSON.stringify(loaded.arguments)!==JSON.stringify(expected))throw Error('Loaded API registration changed before removal');
   occurrences.push(...loaded.processes);
   await unloadAgent(domain,label,{timeoutMs:25000,closed:()=>apiOccurrencesClosed(occurrences)&&apiPortsClosed()});
  }else{
   const deadline=Date.now()+25000;
   while(!apiOccurrencesClosed(occurrences)||!apiPortsClosed()){
    if(Date.now()>=deadline)throw Error('Original API child closure not confirmed');
    await new Promise(resolve=>setTimeout(resolve,200));
   }
  }
 }
 return {wasLoaded,
  async activate(changeSlot){
   shutdownRequested=wasLoaded;
   await stop(original?.arguments??nextArgs,original?.processes??[]);
   originalClosed=true;
   changeSlot();
   atomicAgentPlist(plist,apiAgentPlist(nextArgs));
   // kickstart reuses launchd's old ProgramArguments, even after its plist changes.
   run(['bootstrap',domain,plist]);
  },
  async rollback(restoreSlot){
   if(shutdownRequested&&!originalClosed)throw Error('Original API removal remains unconfirmed');
   if(!originalClosed)return;
   await stop(nextArgs);
   restoreSlot();
   if(previous)atomicAgentPlist(plist,previous);
   else if(fs.existsSync(plist))fs.unlinkSync(plist);
   if(wasLoaded)run(['bootstrap',domain,plist]);
  },
 };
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
 fs.mkdirSync(ingressRuntime,{recursive:true,mode:0o700});
 if(fs.realpathSync(ingressRuntime)!==ingressRuntime||(fs.statSync(ingressRuntime).mode&0o077))
  throw Error('Original owner-only Staging ingress runtime directory required');
 const stableCli=path.join(ingressRuntime,'cli-'+digest(cli)+'.cjs');
 if(!fs.existsSync(stableCli)){
  const temporary=stableCli+'.'+process.pid+'.next';
  fs.copyFileSync(cli,temporary,fs.constants.COPYFILE_EXCL);
  fs.chmodSync(temporary,0o500);
  fs.renameSync(temporary,stableCli);
 }
 if(digest(stableCli)!==digest(cli))throw Error('Staging ingress runtime copy differs from the candidate');
 const ingressArgs=[stableCli,'ingress','--config',configFile,'--drain-file',ingressDrainFile];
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
 // Same program, arguments and configuration: keep the running listener.
 const unchanged=wasLoaded&&previous!==null&&previous.toString('utf8')===contents;
 return {
  async activate() {
   if (unchanged) return;
   changed=true;
   if (wasLoaded) await unloadAgent(domain,ingressLabel);
   atomicAgentPlist(plist,contents);
   run(['bootstrap',domain,plist]);
   // Keep the new copy and the one the previous configuration names for rollback.
   const keep=new Set([path.basename(stableCli)]);
   for (const match of (previous?.toString('utf8')??'').matchAll(/cli-[0-9a-f]{64}\.cjs/g)) keep.add(match[0]);
   for (const name of fs.readdirSync(ingressRuntime)) {
    if (/^cli-[0-9a-f]{64}\.cjs$/.test(name) && !keep.has(name)) {
     try {fs.unlinkSync(path.join(ingressRuntime,name));} catch {/* An unused copy is harmless. */}
    }
   }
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
 if(serverRuntime==='open-orange')requireOpenOrangeNode();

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
 const installation={version:1,apiOnly,sourceSha:artifact.sourceSha,artifactSha256,packageSha256:digest(path.join(next,'server.tgz')),lockSha256:digest(path.join(installRoot,'package-lock.json')),packageFiles,qualificationOnly:true};
 function verifyStorageAndSeal(runtime, engine) {
  if(runtime!==stagingServerRuntime(state) || (engine?.sha256??null)!==(readSharedEngine(state)?.sha256??null))
   throw Error('Staging storage changed before candidate verification');
  execFileSync(process.execPath,[cli,'check','--open-orange','--probe-auth','--config',path.join(state,'serverconfig.json'),'--state-dir',path.join(state,'server'),'--secrets-file',path.join(state,'auth.env')],{cwd:installRoot,env:{...environment,...engine?.environment},stdio:'inherit',timeout:60000});
  if(runtime!==stagingServerRuntime(state) || (engine?.sha256??null)!==(readSharedEngine(state)?.sha256??null))
   throw Error('Staging storage changed during candidate verification');
  fs.writeFileSync(path.join(installRoot,'installation.json'),JSON.stringify({...installation,serverRuntime:runtime,sharedEngineSha256:engine?.sha256??null}),{mode:0o600,flag:'wx'});
 }
 verifyStorageAndSeal(serverRuntime,sharedEngine);

 const gatewayFile=path.join(os.homedir(),'.aglit-ai/development/private-dev-access/gateway.json');
 const gateway=apiOnly?null:privateJson(gatewayFile);
 if(gateway&&gateway.stagingPort!==host.port)throw Error('Staging ingress target differs from the original renderer port');
 const ingress=apiOnly?null:ingressRelease({domain,cli,configFile:gatewayFile,lock,install:installRoot,environment});
 const label='ai.aglit.staging.api',plist=path.join(os.homedir(),'Library/LaunchAgents',label+'.plist');
 const api=apiRelease({domain,label,plist,current,lock});
 let slotChanged=false;
 try {
  await api.activate(()=>{switchSlot(current,previous,next);slotChanged=true;});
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
   await api.rollback(()=>{
    if(!slotChanged)return;
    if(previous)switchSlot(current,next,previous);
    else if(fs.realpathSync(current)===next)fs.unlinkSync(current);
    slotChanged=false;
   });
   if(previous&&api.wasLoaded){
    const prior=manifestAt(previous);
    if(!await completeWhenReady(host.port,prior.sourceSha,digest(path.join(previous,'manifest.json')),async()=>{},serverRuntime))
     throw Error('Original API readiness was not restored');
   }
  } catch {failures.push('renderer/API');}
  try {await ingress?.rollback();} catch {failures.push('TLS ingress');}
  if(previous&&api.wasLoaded&&ingress&&!failures.length){
   try{
    const prior=manifestAt(previous);
    await waitForIngress(gateway.tlsPort,prior.sourceSha,digest(path.join(previous,'manifest.json')),serverRuntime);
   }catch{failures.push('prior TLS ingress readiness');}
  }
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
