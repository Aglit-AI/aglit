#!/usr/bin/env node
'use strict';
// Original Agle only. Default is an observational dry run. No installer, source
// refresh, force option, broad signal, JSON deletion or automatic rollback exists.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {execFileSync,spawn}=require('node:child_process');
const {DatabaseSync}=require('node:sqlite');
const {nativeProcessIdentity}=require('./package-cd-dispatcher.cjs');
const storage=require('./package-cd-storage.cjs');
const hostCapacity=require('../../../scripts/deploy/pipeline-original-host-capacity.cjs');
const DEVICE='6274c588cc041450',HOST='allens-macbook-pro.tailnet.ts.net',LABEL='ai.aglit.package-cd';
const owners=['desktop-app','host-app','mobile-app','model-proxy-service','public-api','web-app'];
const sha=value=>crypto.createHash('sha256').update(typeof value==='string'||Buffer.isBuffer(value)?value:JSON.stringify(value)).digest('hex');
const clock=()=>new Date().toISOString();
function fail(message){throw Error(message);}
function directory(file,privateMode=true){const s=fs.lstatSync(file);if(!s.isDirectory()||s.isSymbolicLink()||fs.realpathSync(file)!==file||s.uid!==process.getuid()||(s.mode&(privateMode?0o077:0o022)))fail('Original bounded directory custody required');}
function bytes(file,maximum=1048576,privateMode=true){
 const before=fs.lstatSync(file);if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.size<1||before.size>maximum||before.uid!==process.getuid()||(before.mode&(privateMode?0o077:0o022))||fs.realpathSync(file)!==file)fail('Original bounded file custody required');
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{const held=fs.fstatSync(fd),value=fs.readFileSync(fd),after=fs.lstatSync(file),last=fs.fstatSync(fd);if(['ino','dev','uid','mode','nlink','size','mtimeMs','ctimeMs'].some(k=>before[k]!==held[k]||held[k]!==after[k]||after[k]!==last[k])||value.length!==before.size)fail('Original file occurrence changed');return value;}finally{fs.closeSync(fd);}
}
function read(file,privateMode=true){const value=bytes(file,1048576,privateMode),text=new TextDecoder('utf-8',{fatal:true}).decode(value);return {value:JSON.parse(text),sha256:sha(value)};}
function command(executable,args,{maximum=4*1024*1024,timeout=10000}={}){const raw=execFileSync(executable,args,{stdio:['ignore','pipe','pipe'],timeout,maxBuffer:maximum,env:{...process.env,LC_ALL:'C',GIT_NO_LAZY_FETCH:'1',GIT_NO_REPLACE_OBJECTS:'1',GIT_OPTIONAL_LOCKS:'0'}});return new TextDecoder('utf-8',{fatal:true}).decode(raw);}
function git(root,args){return command('git',['--no-optional-locks','-c','core.fsmonitor=false','-c','core.commitGraph=false','-c','core.hooksPath=/dev/null','-C',root,...args],{maximum:2*1024*1024}).trim();}
function absent(file){try{fs.lstatSync(file);return false;}catch(error){if(error.code==='ENOENT')return true;throw error;}}
function processRows(){const text=command('/bin/ps',['-axo','pid=,ppid=,command=']);const lines=text.trim().split('\n');if(!lines.length||lines.length>8192)fail('Bounded native process inventory required');return lines.map(line=>{const m=/^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line);if(!m)fail('Native process inventory changed');return {pid:Number(m[1]),ppid:Number(m[2]),command:m[3]};});}
function registration(scope,plist){
 let output;try{output=command('/bin/launchctl',['print',scope],{maximum:65536,timeout:5000});}catch(error){if(error.status===113&&!error.signal)return {registered:false,pid:null};throw Error('Original launcher registration unavailable');}
 const value=key=>new RegExp('^\\s*'+key+' = (.+)$','m').exec(output)?.[1];
 const args=/^\s*arguments = \{\n([\s\S]*?)\n\s*\}/m.exec(output)?.[1].split('\n').map(line=>line.trim()).filter(Boolean);
 if(value('path')!==plist.path||value('program')!==plist.value.ProgramArguments[0]||JSON.stringify(args)!==JSON.stringify(plist.value.ProgramArguments))fail('Registered launcher differs from the retained definition');
 const raw=value('pid');if(raw!==undefined&&!/^\d+$/.test(raw))fail('Original launcher PID unavailable');return {registered:true,pid:raw===undefined?null:Number(raw)};
}
function disabled(domain){const text=command('/bin/launchctl',['print-disabled',domain],{maximum:65536,timeout:5000});const matches=[...text.matchAll(/^\s*"ai\.aglit\.package-cd"\s*=>\s*(true|false)\s*$/gm)];if(matches.length>1)fail('Original disabled registration state is ambiguous');return matches[0]?.[1]==='true';}
function identity(pid,expectedCommand,rows){const row=rows.find(value=>value.pid===pid),native=nativeProcessIdentity(pid);if(!row||native.birth===null||row.command!==expectedCommand)fail('Actual original native process binding required');return {...native,commandSha256:sha(row.command)};}
function inspect(){
 if(process.platform!=='darwin'||typeof process.getuid!=='function'||process.getuid()===0)fail('Original unprivileged Agle runtime required');
 if(require('../src/original-agle-pipeline-identity.cjs').assertOriginalAglePipelineIdentity().deviceId!==DEVICE)fail('Original key-bound Agle device identity required');
 const configPath=path.join(os.homedir(),'.aglit-ai/package-cd/config.json'),config=read(configPath,false),c=config.value;
 if(!Number.isInteger(c.intervalSeconds)||c.intervalSeconds<15||c.intervalSeconds>3600||c.branch!=='master'||c.report?.key!=='package-cd:agle'||!path.isAbsolute(c.stateDirectory||'')||path.resolve(c.stateDirectory)!==c.stateDirectory||!Array.isArray(c.targets)||!c.targets.length||c.targets.length>32||c.targets.some(t=>!/^packages\/[a-z0-9-]+$/.test(t.package||'')||!owners.includes(t.package.slice(9))||!path.isAbsolute(t.directory||'')||t.platform&&t.platform!=='darwin'))fail('Original Agle configuration binding required');
 const actualOwners=[...new Set(c.targets.map(t=>t.package.slice(9)))].sort();if(JSON.stringify(actualOwners)!==JSON.stringify(owners))fail('All original package owner bindings are required');
 directory(c.stateDirectory);const pool=path.join(c.stateDirectory,'controllers');directory(pool);
 const plistPath=path.join(os.homedir(),'Library/LaunchAgents',LABEL+'.plist'),plistBytes=bytes(plistPath,1048576,false);
 const plist={path:plistPath,sha256:sha(plistBytes),value:JSON.parse(command('/usr/bin/plutil',['-convert','json','-o','-',plistPath],{maximum:1048576}))};if(sha(bytes(plistPath,1048576,false))!==plist.sha256)fail('LaunchAgent definition changed');
 const p=plist.value,args=p.ProgramArguments,source=args?.[1]&&path.resolve(path.dirname(args[1]),'../../..');
 if(p.Label!==LABEL||!Array.isArray(args)||args.length!==4||args.some(arg=>typeof arg!=='string'||/[\0\r\n]/.test(arg))||!path.isAbsolute(args[0])||args[1]!==path.join(source,'packages/pipeline-app/scripts/package-cd.cjs')||args[2]!=='--config'||args[3]!==configPath||p.WorkingDirectory!==source||p.StandardOutPath!==path.join(c.stateDirectory,'runner.log')||p.StandardErrorPath!==p.StandardOutPath||p.StartInterval!==c.intervalSeconds||p.RunAtLoad!==true)fail('Exact original LaunchAgent definition required');
 directory(source,false);const sourceCommit=git(source,['rev-parse','HEAD']);if(!/^[a-f0-9]{40}$/.test(sourceCommit)||!['git@github.com:Aglit-AI/monorepo.git','https://github.com/Aglit-AI/monorepo.git','ssh://git@github.com/Aglit-AI/monorepo.git'].includes(git(source,['remote','get-url','origin'])))fail('Original frozen entry repository required');
 for(const relative of ['packages/pipeline-app/scripts/package-cd.cjs','packages/pipeline-app/scripts/package-cd-controller.cjs'])if(!bytes(path.join(source,relative),2*1024*1024,false).equals(Buffer.from(command('git',['--no-optional-locks','-c','core.fsmonitor=false','-C',source,'show',sourceCommit+':'+relative],{maximum:2*1024*1024}))))fail('Committed original launcher source required');
 if(git(source,['status','--porcelain','--untracked-files=no','--','packages/pipeline-app/scripts','packages/pipeline-app/src/package-cd-report.cjs','scripts/deploy','scripts/dev','scripts/install']))fail('Original launcher control source is modified');
 const capacity=storage.configuration(c.targets[0].directory,c.stateDirectory),d=capacity.devices?.[DEVICE];
 if(d?.transport!=='local'||d.physicalHost!==HOST||d.physicalHostSshUser!=='allen'||d.vmName!=='dev-base'||d.guestDns!=='agle.tailnet.ts.net')fail('Original VM and physical host assignment required');
 const hostProof=hostCapacity.inspect(capacity);if(!hostProof||hostProof.deviceId!==DEVICE||hostProof.physicalHost!==HOST||hostProof.vmName!=='dev-base')fail('Pinned original VM backing-host proof required');
 const domain='gui/'+process.getuid(),scope=domain+'/'+LABEL,registered=registration(scope,plist),rows=processRows();let launcher=null,controller=null,active=null;
 if(registered.pid!==null)launcher=identity(registered.pid,args.join(' '),rows);
 const activeFile=path.join(pool,'active.json');if(!absent(activeFile)){
  active=read(activeFile);const a=active.value;
  if(!launcher||a.version!==1||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(a.id||'')||a.launcherPid!==launcher.pid||a.launcherBirth!==launcher.birth||a.configPath!==configPath||a.configSha256!==config.sha256||a.node!==args[0]||a.directory!==path.join(pool,'generations',a.id,'source')||!/^[a-f0-9]{40}$/.test(a.sourceCommit||'')||!/^[a-f0-9]{64}$/.test(a.secretSha256||''))fail('Original active controller binding is unresolved');
  const expected=[a.node,path.join(a.directory,'packages/pipeline-app/scripts/package-cd.cjs'),'--config',configPath,'--controller-generation',a.id].join(' '),matches=rows.filter(row=>row.ppid===launcher.pid&&row.command===expected);
  if(matches.length!==1||git(a.directory,['rev-parse','HEAD'])!==a.sourceCommit)fail('Actual original controller process is unresolved');controller=identity(matches[0].pid,expected,rows);
 }
 const binding={version:1,deviceId:DEVICE,physicalHost:HOST,hostname:os.hostname(),uid:process.getuid(),configPath,configSha256:config.sha256,plistPath,plistSha256:plist.sha256,sourceCommit,registered:registered.registered,launcher,controller,activeSha256:active?.sha256||null};
 return {config:c,capacity,domain,scope,pool,plist,activeFile,binding,bindingSha256:sha(binding),hostProof,wasDisabled:disabled(domain)};
}
function nativeIdle(context){
 const ignored=new Set([process.pid]);let rows=processRows(),at=process.pid;for(let depth=0;at&&depth<32;depth++){ignored.add(at);at=rows.find(row=>row.pid===at)?.ppid;}
 for(const item of [context.binding.launcher,context.binding.controller].filter(Boolean)){const row=rows.find(r=>r.pid===item.pid);if(!row||nativeProcessIdentity(item.pid).birth!==item.birth||sha(row.command)!==item.commandSha256)fail('Original idle process changed');ignored.add(item.pid);}
 const capacity=context.capacity,pin=path.join(capacity.stateDirectory,'physical-host-capacity-known-hosts');bytes(pin,4096);hostCapacity.inspect(capacity);
 const gateway=/^\s*gateway:\s+(\S+)\s*$/m.exec(command('/sbin/route',['-n','get','default'],{maximum:4096}))?.[1];if(require('node:net').isIP(gateway||'')!==4)fail('Original host route unavailable');
 const sshArgs=['-F','/dev/null','-T','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ForwardAgent=no','-o','ClearAllForwardings=yes','-o','PermitLocalCommand=no','-o','ConnectTimeout=5','-o','ConnectionAttempts=1','-o','GlobalKnownHostsFile=/dev/null','-o','UserKnownHostsFile='+pin,'-o','HostKeyAlias='+HOST,'-o','CheckHostIP=no','-o','UpdateHostKeys=no','-o','VerifyHostKeyDNS=no','-o','HostKeyAlgorithms=ssh-ed25519','-o','ControlMaster=no','-o','ControlPath=none','allen@'+gateway];
 const native=/(?:package-cd(?:-controller)?\.cjs|device-pipeline-command\.(?:cjs|js)|heavy-deploy|host-takeover|scripts\/[^\s]*(?:release|deploy|build|pipeline)[^\s]*\.(?:cjs|mjs|js|py)|\b(?:build|pipeline):(?:windows|mac|ios|android|deploy|install)\b)/i,candidate=/\b(?:node|pnpm|npm|yarn|python3?|bash|zsh|sh|xcodebuild|swift|cargo|rustc|clang|cmake|ninja|gradle|java|dotnet|msbuild)(?:\s|$)/i;
 const proofs=[];
 for(const host of [false,true]){
  const run=(executable,args)=>host?command('/usr/bin/ssh',[...sshArgs,'exec '+executable+' '+args.join(' ')],{timeout:15000}):command(executable,args);
  if(host){const lines=run('/bin/ps',['-axo','pid=,ppid=,command=']).trim().split('\n');if(!lines.length||lines.length>8192)fail('Bounded original host process inventory required');rows=lines.map(line=>{const m=/^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line);if(!m)fail('Original host process inventory invalid');return {pid:Number(m[1]),ppid:Number(m[2]),command:m[3]};});}
  const cwd=new Map();let pid;for(const line of run('/usr/sbin/lsof',['-n','-P','-d','cwd','-Fpn']).split('\n')){if(/^p\d+$/.test(line))pid=Number(line.slice(1));else if(line.startsWith('n')&&pid)cwd.set(pid,line.slice(1));}
  const active=rows.filter(row=>(host||!ignored.has(row.pid))&&(native.test(row.command)||candidate.test(row.command)&&(!cwd.has(row.pid)||/(?:\/aglit-ai(?:\/|$)|\/aglit-task-worktrees(?:\/|$)|\/\.aglit-ai\/package-cd(?:\/|$))/.test(cwd.get(row.pid)))));
  if(active.length)fail('Finite/native '+(host?'original host':'guest')+' work remains ('+active.length+' candidates)');proofs.push({scope:host?HOST:'original-agle-guest',sha256:sha({rows,cwd:[...cwd]}),observedAt:clock()});
 }
 bytes(pin,4096);hostCapacity.inspect(capacity);return proofs;
}
function database(file,write){
 directory(path.dirname(file));const before=fs.lstatSync(file);if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.uid!==process.getuid()||(before.mode&0o022)||before.size>512*1024*1024||fs.realpathSync(file)!==file)fail('Original existing native lease required');
 const db=new DatabaseSync(file,{readOnly:!write});try{if(write)db.exec('PRAGMA busy_timeout=0; BEGIN IMMEDIATE');const after=fs.lstatSync(file);if(before.ino!==after.ino||before.dev!==after.dev)fail('Original native lease changed');return db;}catch(error){db.close();throw error;}
}
function idleJournal(db){const columns=db.prepare('PRAGMA table_info(owners)').all().map(v=>v.name).join(',');if(columns!=='owner,observed_id,pending_id,active_id,not_before')fail('Original dispatch schema required');const rows=db.prepare('SELECT * FROM owners ORDER BY owner LIMIT 7').all();if(rows.length!==owners.length||rows.some((row,index)=>row.owner!==owners[index]||row.active_id!==null))fail('Original package owner remains active or unresolved');return sha(rows);}
function saveReceipt(file,value){const temp=file+'.'+crypto.randomUUID()+'.tmp',fd=fs.openSync(temp,'wx',0o600);try{fs.writeFileSync(fd,JSON.stringify(value)+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}fs.renameSync(temp,file);const parent=fs.openSync(path.dirname(file),'r');try{fs.fsyncSync(parent);}finally{fs.closeSync(parent);}}
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function sameProcess(identity){if(!identity)return false;const current=nativeProcessIdentity(identity.pid);if(current.birth===null){try{command('/bin/ps',['-p',String(identity.pid),'-o','pid='],{maximum:1024,timeout:3000});return true;}catch(error){if(error.status===1&&!error.signal)return false;throw error;}}return current.birth===identity.birth;}
async function retire(options){
 const context=inspect();const journalPath=path.join(context.config.stateDirectory,'package-dispatch/journal.sqlite'),readonly=database(journalPath,false);let queueSha256;try{queueSha256=idleJournal(readonly);}finally{readonly.close();}
 const proofs=nativeIdle(context);
 if(!options.retire)return {version:1,kind:'aglit-package-cd-retirement-dry-run',binding:context.binding,bindingSha256:context.bindingSha256,wasDisabled:context.wasDisabled,queueSha256,ownerProof:proofs,fenced:false,retired:false,note:'Observation only; --retire revalidates under held original admission leases. Exact pipeline parity must be verified separately before cutover.'};
 if(options.expectedBinding!==context.bindingSha256)fail('Reviewed original launcher binding changed; perform a new dry run');
 const held=[];let runner,journal,receiptFile,record,bootout;
 function hold(file){const db=database(file,true);held.push(db);return db;}
 function checkpoint(patch){Object.assign(record,patch,{updatedAt:clock()});saveReceipt(receiptFile,record);}
 try{
  journal=hold(journalPath);idleJournal(journal);
  for(const owner of owners)hold(path.join(context.config.stateDirectory,'package-dispatch',owner+'-lease.sqlite'));
  runner=hold(path.join(context.config.stateDirectory,'runner-lock.sqlite'));
  // Recovery/build journals are retained, not reset or interpreted as success.
  for(const file of ['recovery.sqlite','build-current.sqlite'])hold(path.join(context.config.stateDirectory,file));
  const current=inspect();if(current.bindingSha256!==options.expectedBinding||idleJournal(journal)!==queueSha256)fail('Original binding or queue changed before retirement');const ownerProof=nativeIdle(current);
  const receipts=path.join(context.pool,'retirement-attempts');if(absent(receipts))fs.mkdirSync(receipts,{mode:0o700});directory(receipts);
  receiptFile=path.join(receipts,crypto.randomUUID()+'.json');record={version:1,kind:'aglit-package-cd-retirement-v1',deviceId:DEVICE,physicalHost:HOST,binding:context.binding,bindingSha256:context.bindingSha256,queueSha256,ownerProof,createdAt:clock(),retired:false,disable:'not-attempted',bootout:'not-attempted',registrationAbsent:false,normalActiveCleanup:false};checkpoint({});
  checkpoint({disable:'attempted'});try{command('/bin/launchctl',['disable',context.scope],{maximum:4096,timeout:10000});if(!disabled(context.domain))fail('Persistent launcher disable was not acknowledged');checkpoint({disable:'acknowledged'});}catch{checkpoint({disable:'uncertain'});fail('Persistent disable outcome is uncertain; inspect the retirement receipt; no automatic enable was attempted');}
  if(current.binding.registered){
   checkpoint({bootout:'attempted'});const child=spawn('/bin/launchctl',['bootout',context.scope],{stdio:'ignore'});child.unref();let outcome;
   child.once('error',()=>{outcome={failed:true};});child.once('close',(code,signal)=>{outcome={code,signal};});bootout={child,outcome:()=>outcome};
   checkpoint({bootoutPid:child.pid||null});
  }else checkpoint({bootout:'already-absent'});
  const deadline=Date.now()+60000;let releasedRunner=false;
  while(Date.now()<deadline){
   const status=registration(context.scope,context.plist);
   if(!status.registered){
    if(!record.registrationAbsent)checkpoint({registrationAbsent:true});
    // Registration is gone. Retain dispatch+all package admission fences but
    // release runner-lock so the original launcher can do its own active.json
    // cleanup. Holding runner-lock here would manufacture an unresolved exit.
    if(!releasedRunner){runner.close();held.splice(held.indexOf(runner),1);runner=undefined;releasedRunner=true;}
    const closed=!sameProcess(context.binding.launcher)&&!sameProcess(context.binding.controller),cleanup=absent(context.activeFile);
    if(closed&&cleanup&&(!bootout||bootout.outcome()?.code===0&&!bootout.outcome()?.signal)){
     hold(path.join(context.pool,'launcher.sqlite'));runner=hold(path.join(context.config.stateDirectory,'runner-lock.sqlite'));
     if(registration(context.scope,context.plist).registered||!disabled(context.domain)||!absent(context.activeFile)||idleJournal(journal)!==queueSha256)fail('Final native closure or retained queue changed');
     if(sha(bytes(context.binding.configPath,1048576,false))!==context.binding.configSha256||sha(bytes(context.binding.plistPath,1048576,false))!==context.binding.plistSha256)fail('Retained configuration or definition changed');
     const finalContext={...context,binding:{...context.binding,launcher:null,controller:null}};const finalOwnerProof=nativeIdle(finalContext);
     checkpoint({bootout:bootout?'acknowledged':'already-absent',normalActiveCleanup:true,launcherClosed:true,controllerClosed:true,finalOwnerProof,retired:true,completedAt:clock()});
     return {version:1,retired:true,receiptPath:receiptFile,bindingSha256:context.bindingSha256,scope:context.scope,queueSha256,disabled:true,plistPreserved:true,note:'Native admission leases release only after this verified receipt; no migration or parity completion is implied.'};
    }
   }
   if(bootout?.outcome()?.failed||bootout?.outcome()?.code!==undefined&&bootout.outcome().code!==0)fail('Exact launcher bootout was not acknowledged');
   await wait(200);
  }
  fail('Launcher/controller closure or normal active.json cleanup remains unconfirmed; no force action was attempted');
 }catch(error){if(record)checkpoint({retired:false,error:String(error.message||error).slice(0,1000),...(record.bootout==='attempted'?{bootout:'uncertain'}:{})});throw Object.assign(Error(String(error.message||error)),receiptFile?{receiptPath:receiptFile}:{});}
 finally{for(const db of [...held].reverse())try{db.close();}catch{}}
}
function parseArgs(args){let retire=false,expectedBinding;for(let index=0;index<args.length;index++){const value=args[index];if(value==='--dry-run'&&!retire)continue;if(value==='--retire'&&!retire)retire=true;else if(value==='--expect-binding'&&expectedBinding===undefined){expectedBinding=args[++index];if(!/^[a-f0-9]{64}$/.test(expectedBinding||''))fail('Exact reviewed binding SHA256 required');}else fail('Usage: retire-package-cd-launcher.cjs [--dry-run | --retire --expect-binding <sha256>]');}if(retire&&!expectedBinding||!retire&&expectedBinding)fail('Explicit --retire and reviewed --expect-binding must be supplied together');return {retire,expectedBinding};}
if(require.main===module)Promise.resolve().then(()=>retire(parseArgs(process.argv.slice(2)))).then(value=>process.stdout.write(JSON.stringify(value)+'\n')).catch(error=>{process.stderr.write(JSON.stringify({retired:false,error:error.message,...(error.receiptPath?{receiptPath:error.receiptPath}:{})})+'\n');process.exitCode=1;});
module.exports={retire,parseArgs,inspectOriginalLauncher:inspect};
