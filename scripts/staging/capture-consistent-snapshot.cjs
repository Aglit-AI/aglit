#!/usr/bin/env node
'use strict';
// Original-owner consistent capture. Always restores the original live API.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),net=require('node:net');
const {spawn,spawnSync,execFileSync}=require('node:child_process'),{createHash}=require('node:crypto'),{parseArgs}=require('node:util'),{setTimeout:delay}=require('node:timers/promises');
const hash=x=>createHash('sha256').update(x).digest('hex');
function directory(p){const s=fs.lstatSync(p);if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==process.getuid()||fs.realpathSync(p)!==p||(s.mode&0o077))throw Error('private_original_directory_required');}
async function listening(port){return new Promise(r=>{const s=net.connect({host:'127.0.0.1',port});s.once('connect',()=>{s.destroy();r(true);});s.once('error',()=>r(false));s.setTimeout(1000,()=>{s.destroy();r(false);});});}
function databases(root){let count=0;const entries=[];const h=createHash('sha256');function visit(p,depth){if(depth>5)throw Error('bounded_tree_required');for(const e of fs.readdirSync(p,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){const f=path.join(p,e.name),s=fs.lstatSync(f);if(s.isSymbolicLink()||s.uid!==process.getuid())throw Error('original_entry_required');if(s.isDirectory()){if(e.name!=='blobs')visit(f,depth+1);}else if(/\.sqlite(?:-wal)?$/.test(e.name)){if(!s.isFile()||++count>100||s.size>512*1024**2)throw Error('bounded_database_required');const relative=path.relative(root,f),sha256=hash(fs.readFileSync(f));entries.push({path:relative,sha256,size:s.size});h.update(relative+'\n'+sha256+'\n');}}}for(const n of ['kv','r2','do'])visit(path.join(root,n),0);return {count,sha256:h.digest('hex'),entries};}
// Capture only after the call site has stopped the original writer and has
// custody of its recovery. This function never starts or switches a service.
async function captureFrozen({state,out,current,slot,tools,thinR2,baseSnapshot,plist,plistHash,receipt,run}){
 const verifyStopped=async()=>{
  if(await listening(58987)||await listening(58988))throw Error('api_drain_incomplete');
  if(hash(fs.readFileSync(plist))!==plistHash||fs.realpathSync(path.join(state,'current'))!==current)throw Error('original_release_changed');
 };
 await verifyStopped();
 const frozenAt=new Date().toISOString(),before=databases(path.join(state,'server'));
 console.log(JSON.stringify({phase:'staging-writes-paused',frozenAt,slot,sourceSha:receipt.sourceSha}));
 const r2Base=baseSnapshot ?? path.join(state,'migration-efto127','r2-full-1');
 await run('archive-r2-snapshot.cjs',['--out',out+'-r2','--base-archive',r2Base,...(thinR2?['--thin']:[])]);
 await run('archive-kv-snapshot.cjs',['--out',out+'-kv']);
 await run('export-durable-snapshot.cjs',['--tools',tools,'--out',out+'-do']);
 const after=databases(path.join(state,'server'));
 const check={before,after,apiListening:await listening(58987),workerListening:await listening(58988),plistUnchanged:hash(fs.readFileSync(plist))===plistHash,releaseUnchanged:fs.realpathSync(path.join(state,'current'))===current};
 fs.writeFileSync(path.join(out,'consistency.json'),JSON.stringify(check),{flag:'wx',mode:0o600});
 if(JSON.stringify(before)!==JSON.stringify(after)||check.apiListening||check.workerListening||!check.plistUnchanged||!check.releaseUnchanged)throw Error('frozen_source_changed');
 const name=path.basename(out);
 const result={version:1,purpose:'consistent-staging-capture',consistentSnapshot:true,liveCutover:false,frozenAt,capturedAt:new Date().toISOString(),sourceSha:receipt.sourceSha,artifactSha256:receipt.artifactSha256,databasesVerified:before.count,sourceDatabasesSha256:before.sha256,stores:{r2:name+'-r2',kv:name+'-kv',durable:name+'-do'}};
 fs.writeFileSync(path.join(out,'capture.json'),JSON.stringify(result,null,2),{flag:'wx',mode:0o600});
 console.log(JSON.stringify(result));
 return result;
}
async function main(){
 process.umask(0o077);const {values}=parseArgs({options:{name:{type:'string'},tools:{type:'string'},'thin-r2':{type:'boolean'},check:{type:'boolean'},'check-cutover-ingress':{type:'boolean'}}}),state=path.join(os.homedir(),'.aglit-ai/staging'),root=path.join(state,'migration-efto127');
 directory(state);directory(root);directory(values.tools);if(!/^consistent-[1-9][0-9]*$/.test(values.name||'')||path.dirname(values.tools)!==root)throw Error('explicit_private_capture_required');
 const out=path.join(root,values.name);if(fs.existsSync(out)||['r2','kv','do'].some(n=>fs.existsSync(out+'-'+n)))throw Error('new_capture_required');
 const r2Base=path.join(root,'r2-full-1');
 if(values['thin-r2']){
  directory(r2Base);const base=JSON.parse(fs.readFileSync(path.join(r2Base,'snapshot.json'),'utf8'));
  if(base.purpose!=='r2-source-projection'||base.complete!==true||base.thin||!/^[a-f0-9]{64}$/.test(base.logicalSha256))throw Error('complete_r2_baseline_required');
 }
 const host=JSON.parse(fs.readFileSync(path.join(state,'host.json'),'utf8')),uuid=execFileSync('/usr/sbin/ioreg',['-rd1','-c','IOPlatformExpertDevice'],{encoding:'utf8'}).match(/"IOPlatformUUID" = "([A-F0-9-]+)"/)?.[1];
 if(host.hardwareUuid!==uuid||host.port!==58987)throw Error('original_host_required');
 const checkIngress=values.check&&values['check-cutover-ingress'];
 if(values['check-cutover-ingress']&&!checkIngress)throw Error('cutover_ingress_check_requires_read_only_mode');
 if(fs.existsSync(path.join(state,'transfer.lock')))throw Error('active_staging_deployment_custody:transfer.lock');
 if(!checkIngress&&fs.existsSync(path.join(state,'candidate.lock')))throw Error('active_staging_deployment_custody:candidate.lock');
 const current=fs.realpathSync(path.join(state,'current')),slot=path.basename(current);if(!['a','b'].includes(slot)||path.dirname(current)!==path.join(state,'releases'))throw Error('original_release_required');
 const receipt=JSON.parse(fs.readFileSync(path.join(state,'server-install-'+slot,'installation.json'),'utf8'));
 // A successful rollout retains its installed candidate lease until a successor
 // replaces it. Observe that lease only in a read-only ingress preflight.
 const installedLease=()=>{
  if(!fs.existsSync(path.join(state,'candidate.lock')))return null;
  const custody=require(path.join(current,'transfer-custody.cjs')).createCustody();
  const candidate=custody.pending(state)?.candidate;
  if(candidate?.binding?.sourceSha!==receipt.sourceSha||candidate?.binding?.artifactSha256!==receipt.artifactSha256||candidate.slot!==slot)throw Error('installed_candidate_custody_unverified');
  return candidate.leaseSha256;
 };
 const leaseBefore=checkIngress?installedLease():null;
 const domain='gui/'+process.getuid(),label='ai.aglit.staging.api',target=domain+'/'+label,plist=path.join(os.homedir(),'Library/LaunchAgents',label+'.plist'),plistHash=hash(fs.readFileSync(plist));
 const config=JSON.parse(execFileSync('/usr/bin/plutil',['-convert','json','-o','-',plist],{encoding:'utf8'}));if(config.Label!==label||config.ProgramArguments?.[0]!==process.execPath||config.ProgramArguments?.[1]!==path.join(state,'current/runtime.cjs'))throw Error('original_service_required');
 execFileSync('/bin/launchctl',['print',target],{stdio:'pipe',timeout:10000});
 const revision=await fetch('http://127.0.0.1:58987/__aglit_staging_revision',{signal:AbortSignal.timeout(3000)});
 const running=revision.ok?await revision.json():null;
 if(running?.sourceSha!==receipt.sourceSha||running?.artifactSha256!==receipt.artifactSha256||running?.serverRuntime!=='miniflare')throw Error('serving_original_miniflare_release_required');
 if(values.check){
  if(checkIngress){
   if(process.env.NODE_TLS_REJECT_UNAUTHORIZED==='0')throw Error('staging_ingress_preflight_requires_verified_tls');
   const fence=path.join(state,'ingress-maintenance');
   try{fs.lstatSync(fence);throw Error('staging_ingress_already_fenced');}catch(error){if(error.code!=='ENOENT')throw error;}
   const ingress='ai.aglit.staging.tls-gateway';
   const ingressPlist=path.join(os.homedir(),'Library/LaunchAgents',ingress+'.plist');
   const gateway=JSON.parse(execFileSync('/usr/bin/plutil',['-convert','json','-o','-',ingressPlist],{encoding:'utf8',timeout:5000}));
   const args=gateway.ProgramArguments;
   if(gateway.Label!==ingress||!Array.isArray(args)||args.indexOf('--drain-file')<0||args[args.indexOf('--drain-file')+1]!==fence)throw Error('staging_ingress_drain_not_configured');
   const loaded=execFileSync('/bin/launchctl',['print',domain+'/'+ingress],{encoding:'utf8',timeout:10000});
   const runningArgs=loaded.match(/\barguments\s*=\s*\{\s*\n([\s\S]*?)\n\s*\}/)?.[1].split('\n').map(line=>line.trim());
   if(!runningArgs?.some((argument,index)=>argument==='--drain-file'&&runningArgs[index+1]===fence)||!/^\s*state = running\s*$/m.test(loaded))throw Error('staging_ingress_drain_not_loaded');
   const publicRevision=await fetch('https://staging.aglit.ai/__aglit_staging_revision',{redirect:'error',signal:AbortSignal.timeout(5000)});
   const publicResult=publicRevision.ok?await publicRevision.json():null;
   if(publicResult?.sourceSha!==running.sourceSha||publicResult?.artifactSha256!==running.artifactSha256||publicResult?.serverRuntime!==running.serverRuntime)throw Error('public_staging_revision_mismatch');
   for(const lock of ['transfer.lock','ingress-maintenance'])if(fs.existsSync(path.join(state,lock)))throw Error('staging_custody_changed_during_preflight:'+lock);
   if(fs.realpathSync(path.join(state,'current'))!==current||leaseBefore!==installedLease())throw Error('staging_release_changed_during_preflight');
  }
  console.log(JSON.stringify({purpose:'consistent-staging-capture-preflight',slot,sourceSha:receipt.sourceSha,artifactSha256:receipt.artifactSha256,serverRuntime:running.serverRuntime,thinR2:!!values['thin-r2'],ingressReady:!!values['check-cutover-ingress'],writesPaused:false,liveCutover:false}));return;
 }
 fs.mkdirSync(out,{mode:0o700});
 const lease=path.join(out,'resume-required.json'),watchdog=path.join(out,'recovery.cjs');let paused=false,child,recovery,interrupted=false;const began=Date.now();
 fs.writeFileSync(watchdog,`const fs=require('node:fs'),{spawnSync}=require('node:child_process');const lease=${JSON.stringify(lease)},owner=${process.pid},deadline=Date.now()+240000;const timer=setInterval(()=>{if(!fs.existsSync(lease)){clearInterval(timer);return;}let alive=true;try{process.kill(owner,0);}catch{alive=false;}if(alive&&Date.now()<deadline)return;if(spawnSync('/bin/launchctl',['print',${JSON.stringify(target)}],{stdio:'ignore',timeout:10000}).status!==0)spawnSync('/bin/launchctl',['bootstrap',${JSON.stringify(domain)},${JSON.stringify(plist)}],{stdio:'ignore',timeout:20000});fs.writeFileSync(${JSON.stringify(path.join(out,'watchdog-resumed.json'))},JSON.stringify({attemptedAt:new Date().toISOString()}),{mode:0o600});clearInterval(timer);},1000);`,{flag:'wx',mode:0o600});
 async function restore(){if(!paused)return;if(spawnSync('/bin/launchctl',['print',target],{stdio:'ignore',timeout:10000}).status!==0)execFileSync('/bin/launchctl',['bootstrap',domain,plist],{stdio:'pipe',timeout:20000});const deadline=Date.now()+90000;while(Date.now()<deadline){try{const r=await fetch('http://127.0.0.1:58987/__aglit_staging_revision',{signal:AbortSignal.timeout(3000)});if(r.ok){const b=await r.json();if(b.sourceSha===receipt.sourceSha&&b.artifactSha256===receipt.artifactSha256&&b.serverRuntime==='miniflare'){fs.writeFileSync(path.join(out,'recovery.json'),JSON.stringify({serviceResumed:true,sourceSha:b.sourceSha,artifactSha256:b.artifactSha256,serverRuntime:b.serverRuntime,originalReleasePreserved:true,recoveredAt:new Date().toISOString()}),{mode:0o600});paused=false;if(fs.existsSync(lease))fs.unlinkSync(lease);return;}}}catch{}await delay(500);}throw Error('service_recovery_unverified');}
 async function run(script,args){const remaining=180000-(Date.now()-began);if(interrupted||remaining<=0)throw Error('capture_window_exceeded');child=spawn(process.execPath,[path.join(__dirname,script),...args],{stdio:['ignore','inherit','inherit'],env:{HOME:os.homedir(),PATH:path.dirname(process.execPath)+':/usr/bin:/bin',AGLIT_FROZEN_CAPTURE:'1'}});const timer=setTimeout(()=>child.kill('SIGTERM'),remaining);try{const code=await new Promise((r,j)=>{child.once('error',j);child.once('exit',r);});if(code!==0||interrupted)throw Error('capture_helper_failed');}finally{clearTimeout(timer);child=null;}}
 const interrupt=()=>{interrupted=true;if(child)child.kill('SIGTERM');};for(const s of ['SIGTERM','SIGHUP','SIGINT'])process.once(s,interrupt);
 try{
  fs.writeFileSync(lease,JSON.stringify({version:1,pid:process.pid,sourceSha:receipt.sourceSha,startedAt:new Date().toISOString()}),{flag:'wx',mode:0o600});
  const log=fs.openSync(path.join(out,'recovery.log'),'wx',0o600);recovery=spawn(process.execPath,[watchdog],{detached:true,stdio:['ignore',log,log],env:{HOME:os.homedir(),PATH:'/usr/bin:/bin'}});fs.closeSync(log);recovery.unref();paused=true;
  execFileSync('/bin/launchctl',['bootout',target],{stdio:'pipe',timeout:25000});const deadline=Date.now()+30000;while(await listening(58987)||await listening(58988)){if(Date.now()>deadline)throw Error('api_drain_incomplete');await delay(250);}
  await captureFrozen({state,out,current,slot,tools:values.tools,thinR2:values['thin-r2'],plist,plistHash,receipt,run});
 }finally{try{await restore();}finally{if(!paused&&recovery)try{recovery.kill('SIGTERM');}catch{}for(const s of ['SIGTERM','SIGHUP','SIGINT'])process.removeListener(s,interrupt);}}
 console.log(JSON.stringify({purpose:'consistent-capture-recovery',serviceResumed:!paused,liveCutover:false}));
}
if(require.main===module)main().catch(e=>{console.error('Consistent capture stopped ('+(e.code||e.message||'capture_failed')+'). Inspect the private recovery receipt before retrying.');process.exitCode=1;});
module.exports={main,captureFrozen};
