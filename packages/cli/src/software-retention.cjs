'use strict';
// Invoked by the existing update lifecycle (including deferred attempts), never a
// timer. Reuse its original updater lock and preserve every selected, previous,
// pending, recovery, service and native input.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const npmStagingConfig='registry=https://registry.npmjs.org/\n@aglit-ai:registry=https://registry.npmjs.org/\n';
const environments=require('./environment.cjs');
class RetentionError extends Error {}
const need=(v,m)=>{if(!v)throw new RetentionError(m);};
// Windows collected nothing until 2026-12-14: every update left a whole runtime behind and
// a 64 GB PC ran out of disk after five of them. It has no POSIX owner and no open-file
// inventory, so there the per-user installation root stands for ownership and a
// generation is renamed before removal: Windows refuses to rename a folder in use.
const win=process.platform==='win32';
const owned=s=>win||s.uid===process.getuid();
const samePath=(a,b)=>win?a.toLowerCase()===b.toLowerCase():a===b;
const within=(text,p)=>win?text.toLowerCase().includes(p.toLowerCase()):text.includes(p);
const REMOVING=/^(\d+\.\d+\.\d+-[A-Za-z0-9]{6}|aglit-cli-[A-Za-z0-9]{6})\.removing-[0-9a-f-]{36}$/;
function cleanupFailureReason(error){
 if(error instanceof RetentionError)return error.message;
 if(error instanceof SyntaxError)return 'Invalid retention metadata';
 if(typeof error?.code==='string'&&/^E[A-Z0-9]{2,24}$/.test(error.code))return 'Filesystem or process error ('+error.code+')';
 return 'Unexpected retention error';
}
function read(file){const s=fs.lstatSync(file);need(s.isFile()&&!s.isSymbolicLink()&&owned(s)&&s.nlink===1&&s.size<=1048576,'Original software control unavailable');return {raw:fs.readFileSync(file),stamp:[s.ino,s.size,s.mtimeMs,s.ctimeMs]};}
function directory(p){const s=fs.lstatSync(p);need(s.isDirectory()&&!s.isSymbolicLink()&&owned(s)&&samePath(fs.realpathSync(p),p),'Owned software directory required');return s;}
function handoffInProgress(root){return ['update-transaction.json','update-activation.json'].some(name=>fs.existsSync(path.join(root,name)));}
function controls(root){
 // Only live installation, previous, pending, CLI and startup selections retain
 // software. Failure reports and old rollback receipts remain history, never pins.
 // A staged pending update is not a handoff: it can wait for days (for example on a
 // signed-out Desktop), so it pins its own generations instead of blocking collection.
 need(!handoffInProgress(root),'Restart handoff in progress');
 const held=['installation.json','installation.previous.json','pending-update.json','cli-installation.json','cli-startup.json'].filter(n=>fs.existsSync(path.join(root,n))).map(n=>{
  const file=path.join(root,n),value=read(file);return {file,raw:value.raw,record:JSON.parse(value.raw)};
 });
 const installed=held.find(v=>path.basename(v.file)==='installation.json')?.record;
 need(installed?.kind==='aglit-computer-use-installation-v1'&&installed.root===root&&typeof installed.executable==='string'&&path.isAbsolute(installed.executable),'Original installation selection required');
 const references=[installed.executable];
 const runtimes=path.join(root,'runtimes')+path.sep,clis=path.join(root,'cli')+path.sep;
 const previous=held.find(v=>path.basename(v.file)==='installation.previous.json')?.record;
 if(previous){need(previous.kind==='aglit-computer-use-installation-v1'&&previous.root===root&&typeof previous.executable==='string','Original previous installation required');references.push(previous.executable);}
 const pending=held.find(v=>path.basename(v.file)==='pending-update.json')?.record;
 if(pending){
  need(pending.kind==='aglit-cli-pending-update-v1'&&typeof pending.runtime?.executable==='string'&&pending.runtime.executable.startsWith(runtimes)&&
   typeof pending.candidate?.directory==='string'&&pending.candidate.directory.startsWith(clis),'Original pending update required');
  references.push(pending.runtime.executable,pending.candidate.directory);
 }
 const cli=held.find(v=>path.basename(v.file)==='cli-installation.json')?.record;
 if(cli){
  need(cli.kind==='aglit-cli-installation-v1','Original CLI selection required');
  // The normal CLI handoff clears previous before collection; retain it until
  // that producer has committed the pointer transition.
  for(const selected of [cli.current,cli.previous])if(selected){
   need(typeof selected.directory==='string'&&selected.directory.startsWith(clis),'Original CLI directory required');
   references.push(selected.directory);
  }
 }
 const startup=held.find(v=>path.basename(v.file)==='cli-startup.json')?.record;
 if(startup){need(startup.kind==='aglit-computer-use-cli-startup-v1'&&typeof startup.nodeExecutable==='string','Original startup selection required');references.push(startup.nodeExecutable);}
 return {installed,stamp:JSON.stringify(held.map(v=>({file:v.file,sha256:crypto.createHash('sha256').update(v.raw).digest('hex')}))),references};
}
function native(){
 const options={encoding:'utf8',timeout:45000,maxBuffer:64*1024*1024};
 const scan=(command,args,label)=>{
  const result=spawnSync(command,args,options);
  need(result.error?.code!=='ETIMEDOUT',label+' inventory timed out');
  need(!result.error&&!result.signal&&result.status===0&&!result.stderr,label+' inventory incomplete');
  return result.stdout;
 };
 if(win){
  // Windows has no open-file inventory. Running programs and their command lines are
  // checked here; a file held open another way stops the rename in prune().
  const powershell=path.join(process.env.SystemRoot||'C:\\Windows','System32/WindowsPowerShell/v1.0/powershell.exe');
  const result=spawnSync(powershell,['-NoLogo','-NoProfile','-NonInteractive','-Command',
   "$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue';Get-CimInstance Win32_Process|ForEach-Object{$_.ExecutablePath;$_.CommandLine}"],
   {...options,windowsHide:true,env:{...process.env,PSModulePath:path.join(path.dirname(powershell),'Modules')}});
  need(result.error?.code!=='ETIMEDOUT','Process inventory timed out');
  need(!result.error&&!result.signal&&result.status===0&&result.stdout.trim().length>0,'Process inventory incomplete');
  return result.stdout;
 }
 // -w: lsof warns on stderr about file systems it cannot stat (a stalled network
 // project mount, for one). Software lives on the local volume, and one such warning
 // used to abandon the whole pass, so superseded runtimes were never collected.
 return scan('/bin/ps',['-axo','args='],'Process')+'\n'+scan('/usr/sbin/lsof',['-w','-nP','-Fpn'],'Open-file');
}
function software(p,lane,environment){
 directory(p);const names=fs.readdirSync(p),allowed=lane==='runtimes'?['runtime','.DS_Store']:['node_modules','package.json','package-lock.json','.DS_Store'];
 const incomplete=lane==='cli'&&/^aglit-cli-[A-Za-z0-9]{6}$/.test(path.basename(p))&&names.includes('npmrc');
 if(incomplete){
  need(read(path.join(p,'npmrc')).raw.toString('utf8')===npmStagingConfig,'Unknown npm staging config preserved');
  allowed.push('npmrc');
 }
 need(names.every(n=>allowed.includes(n)),'Unknown software-generation contents preserved');
 if(lane==='runtimes'){
  const runtime=path.join(p,'runtime'),bundleName=environment.productName+'.app';
  directory(runtime);
  if(win){
   // The release decides whether a Windows runtime is signed, so identify it by the
   // layout the installer writes inside this private installation root.
   need(fs.lstatSync(path.join(runtime,environment.productName+'.exe')).isFile()&&
    fs.lstatSync(path.join(runtime,'resources')).isDirectory(),'Original runtime executable required');
  }else{
  need(fs.readdirSync(runtime).every(n=>[bundleName,'.DS_Store'].includes(n)),'Original runtime bundle required');
  const bundle=path.join(runtime,bundleName);directory(bundle);
  need(fs.existsSync(path.join(bundle,'Contents/MacOS',environment.productName)),'Original runtime executable required');
  const requirement='=anchor apple generic and identifier "'+environment.appId+'" and (certificate leaf[subject.OU] = "JXF6MR68Q8" or certificate leaf[subject.OU] = "8DVJD3J343")';
  const verified=spawnSync('/usr/bin/codesign',['--verify','--deep','--strict','--test-requirement',requirement,bundle],{encoding:'utf8',timeout:45000,maxBuffer:1048576});
  need(!verified.error&&!verified.signal&&verified.status===0,'Original signed runtime bundle required');
  }
 }else{
  const candidates=[path.join(p,'package.json'),path.join(p,'node_modules/@aglit-ai/cli/package.json')];
  const originalPackage=candidates.some(file=>{try{return JSON.parse(read(file).raw).name==='@aglit-ai/cli';}catch{return false;}});
  const stagingManifest=incomplete&&JSON.parse(read(candidates[0]).raw);
  need(originalPackage||(stagingManifest&&Object.keys(stagingManifest).join(',')==='private'&&stagingManifest.private===true),'Original CLI package required');
 }
 const pending=[p];let count=0;
 while(pending.length){for(const e of fs.readdirSync(pending.pop(),{withFileTypes:true})){
  need(++count<=100000,'Software inventory bound reached');
  const entryPath=path.join(e.parentPath||e.path,e.name),relative=path.relative(p,entryPath);
  const packagedCode=lane==='runtimes'||relative.split(path.sep).includes('node_modules');
  need(!/^(auth\.json|credentials\.json|storage-v2\.sqlite.*|state_\d+\.sqlite.*|history\.jsonl|rollout-.*\.jsonl)$/i.test(e.name)&&
    !(e.isDirectory()&&!packagedCode&&/^(profile|agents|sessions)$/i.test(e.name)),'Embedded user state preserved');
  if(e.isDirectory())pending.push(path.join(e.parentPath||e.path,e.name));
 }}
}
function prune(root,{maxCandidates=4,preview=false}={}){
 if(process.platform!=='darwin'&&!win)return {disposition:'preserved',reason:'native-platform-not-qualified'};
 need(Number.isInteger(maxCandidates)&&maxCandidates>=1&&maxCandidates<=4,'Bounded software collection required');directory(root);
 need(typeof preview==='boolean','Explicit software preview required');
 const lock=path.join(root,'updating.lock');let own=false,held,nonce;
 try{
  if(fs.existsSync(lock)){held=read(lock);const v=JSON.parse(held.raw);need(Object.keys(v).sort().join(',')==='nonce,pid'&&Number.isSafeInteger(v.pid)&&typeof v.nonce==='string'&&v.nonce.length>0,'Original updater owner required');if(v.pid!==process.pid)return {disposition:'preserved',reason:'existing-updater-owner'};nonce=v.nonce;}
  else{nonce=crypto.randomUUID();fs.writeFileSync(lock,JSON.stringify({pid:process.pid,nonce})+'\n',{flag:'wx',mode:0o600});own=true;held=read(lock);}
  const assertLock=()=>{const now=read(lock);need(now.raw.equals(held.raw)&&JSON.stringify(now.stamp)===JSON.stringify(held.stamp),'Original updater lock changed');};
  if(handoffInProgress(root))return {disposition:'preserved',reason:'restart-handoff-in-progress'};
  const baseline=controls(root);
  const installed=baseline.installed;
  const environment=environments.current(installed.environment||'production');
  const miniComputer=require('./mini-computer-installation.cjs');
  if(root===miniComputer.paths().root){
   need(environment.name==='production','Original enrolled Production guest required');
   // Enrolled guests keep their private profile beside the installation directory.
   // The launcher verifies the VM, owner record and selected runtime together.
   miniComputer.runtimeContext(installed.executable);
  }else{
   need(installed.miniComputerOwnerSha256===undefined&&installed.profile===path.join(root,environment.profileName),'Original installed profile binding required');
  }
  const previous=path.join(root,'software-retention.json');if(fs.existsSync(previous)){const v=JSON.parse(read(previous).raw);need(v.kind==='aglit-cli-software-retention-v1'&&v.version===1,'Original retention record required');}
  const rows=[];let inspected=0;
  // Do not spend a pass on an active generation or on unexplained contents.
  const readers=native();
  for(const lane of ['runtimes','cli']){
   const parent=path.join(root,lane);if(!fs.existsSync(parent))continue;directory(parent);
   const candidates=fs.readdirSync(parent,{withFileTypes:true}).filter(e=>e.isDirectory()&&!e.isSymbolicLink()).map(e=>path.join(parent,e.name));
   // A generation renamed by an earlier pass passed every check then; finish removing it.
   for(const p of candidates.filter(c=>win&&REMOVING.test(path.basename(c)))){
    let disposition='preserved',reason;
    try{if(preview)disposition='eligible';else{fs.rmSync(p,{recursive:true,maxRetries:3,retryDelay:200});disposition='removed';}}
    catch(error){reason=String(error.message).slice(0,160);}finally{rows.push({path:p,disposition,...(reason?{reason}:{})});}
   }
   for(const p of candidates){let disposition='preserved',reason;
    if(win&&REMOVING.test(path.basename(p)))continue;
    try{
     if(baseline.references.some(reference=>samePath(reference,p)||samePath(reference.slice(0,p.length+1),p+path.sep))){reason='selected-or-recovery-input';continue;}
     if(within(readers,p)){reason='native-software-input';continue;}
     if(lane==='cli'&&Date.now()-fs.lstatSync(p).mtimeMs<3600000){reason='recent-writer';continue;}
     if(inspected>=maxCandidates){reason='inspection-budget';continue;}
     const original=directory(p);software(p,lane,environment);inspected++;
     need(!within(native(),p),'Native software input remains active');
     assertLock();need(controls(root).stamp===baseline.stamp,'Software selections changed');need(directory(p).ino===original.ino,'Software directory changed');
     need(!within(native(),p),'Software input acquired a native reader');assertLock();need(controls(root).stamp===baseline.stamp,'Software input selection changed');
     if(preview)disposition='eligible';
     else if(win){
      const moved=p+'.removing-'+crypto.randomUUID();
      try{fs.renameSync(p,moved);}
      catch(error){if(['EPERM','EBUSY','EACCES','ENOTEMPTY'].includes(error.code)){reason='native-software-input';continue;}throw error;}
      fs.rmSync(moved,{recursive:true,maxRetries:3,retryDelay:200});disposition='removed';
     }else{fs.rmSync(p,{recursive:true});disposition='removed';}
    }catch(error){reason=String(error.message).slice(0,160);}finally{rows.push({path:p,disposition,...(reason?{reason}:{})});}
   }
  }
  const result={kind:'aglit-cli-software-retention-v1',version:1,observedAt:new Date().toISOString(),rows};
  if(preview)return {...result,preview:true};
  const target=path.join(root,'software-retention.json'),temporary=target+'.'+nonce;fs.writeFileSync(temporary,JSON.stringify(result)+'\n',{flag:'wx',mode:0o600});assertLock();fs.renameSync(temporary,target);return result;
 }finally{if(own){const current=read(lock);if(JSON.parse(current.raw).nonce===nonce)fs.unlinkSync(lock);}}
}
module.exports={prune,cleanupFailureReason};
if(require.main===module){const args=process.argv.slice(2);if(args.length!==2||args[0]!=='--root')throw Error('Explicit original software root required');console.log(JSON.stringify(prune(args[1])));}
