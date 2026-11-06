#!/usr/bin/env node
'use strict';
// Operator-only migration of a paused original Mac folder; never loaded by the sync engine.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),net=require('node:net');
const m=require('../../packages/desktop-app/api/src/services/devices/folder-sync-uuid-migration.cjs');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
function need(v,s){if(!v)throw Error(s);}
function directory(p){const s=fs.lstatSync(p);need(s.isDirectory()&&!s.isSymbolicLink()&&fs.realpathSync(p)===p&&s.uid===process.getuid(),'Original owned canonical directory required');}
function read(p,privateFile=false,limit=64*1024*1024){
 const s=fs.lstatSync(p);need(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1&&s.uid===process.getuid()&&s.size<=limit&&(!privateFile||!(s.mode&0o077)),'Original bounded owned file required');
 const b=fs.readFileSync(p),t=fs.lstatSync(p);need(s.dev===t.dev&&s.ino===t.ino&&s.size===b.length&&s.mtimeMs===t.mtimeMs,'Migration input changed');return b;
}
function atomic(p,b){const t=path.join(path.dirname(p),'.uuid-next-'+crypto.randomUUID());try{fs.writeFileSync(t,b,{flag:'wx',mode:0o600});fs.renameSync(t,p);}finally{if(fs.existsSync(t))fs.unlinkSync(t);}}
async function stopped(receipt,pid){
 need(Number.isSafeInteger(pid)&&pid>1,'Exact stopped original runtime PID required');
 try{process.kill(pid,0);throw Error('Original runtime remains active');}catch(e){if(e.code!=='ESRCH')throw e;}
 for(const port of receipt.ports)await new Promise((resolve,reject)=>{
  const s=net.connect({host:'127.0.0.1',port});s.setTimeout(1500);
  s.once('connect',()=>{s.destroy();reject(Error('Original runtime listener remains active'));});
  s.once('timeout',()=>{s.destroy();reject(Error('Could not prove original listener stopped'));});
  s.once('error',e=>{s.destroy();e.code==='ECONNREFUSED'?resolve():reject(e);});
 });
}

async function paused(receipt,identity,v){
 const pid=Number(v['--paused-runtime-pid']);need(Number.isSafeInteger(pid)&&pid>1,'Original paused native PID required');
 const cp=require('node:child_process'),args=cp.execFileSync('/bin/ps',['-ww','-p',String(pid),'-o','args='],{encoding:'utf8',timeout:5000}).trim();
 need(args===[receipt.executable,path.join(receipt.root,'source-app'),'--computer-use'].join(' '),'Original paused native process changed');
 const env=cp.execFileSync('/bin/ps',['eww','-p',String(pid),'-o','command='],{encoding:'utf8',timeout:5000});
 need(/(?:^| )AGLIT_FOLDER_SYNC_PAUSED=1(?: |$)/.test(env),'Original native sync pause is absent');
 const entry=JSON.parse(read(path.join(receipt.root,'source-app/package.json'),true,16384)).main;
 need(typeof entry==='string'&&path.isAbsolute(entry),'Original compiled native entry required');
 const supervisor=path.join(path.dirname(entry),'runtime-generation-supervisor.js');
 need(hash(read(entry,false))===v['--runtime-main-sha256']&&hash(read(supervisor,false))===v['--runtime-supervisor-sha256'],'Qualified native pause closure changed');
 const {callLocalSdkIpc,closeLocalSdkIpcConnections}=require('@aglit-ai/sdk');let rejected=false;
 try{await callLocalSdkIpc({method:'GET',path:'/agents/'+identity.employeeId+'/folder-sync'},{configPath:path.join(receipt.profile,'ipc/sdk-ipc.json'),timeoutMs:10000});}
 catch(e){rejected=e.message==='HTTP 409: Folder synchronization is paused for migration (AGLIT_FOLDER_SYNC_PAUSED=1)';}
 finally{closeLocalSdkIpcConnections();}
 need(rejected,'Original native folder service is not provably paused before allocation');
 need(cp.execFileSync('/bin/ps',['-ww','-p',String(pid),'-o','args='],{encoding:'utf8',timeout:5000}).trim()===args,'Paused native process changed during admission');
}
async function main(){
 need(process.platform==='darwin','This operator requires the qualified original Mac custody boundary');
 const args=process.argv.slice(2),v={};
 for(let i=0;i<args.length;i++){const k=args[i];need(['--profile','--device-id','--map','--map-sha256','--folder-id','--receipt-sha256','--executable-sha256','--expected-plan','--stopped-runtime-pid','--apply','--paused-runtime-pid','--runtime-main-sha256','--runtime-supervisor-sha256'].includes(k)&&v[k]===undefined,'Unknown or repeated migration option');v[k]=k==='--apply'?true:args[++i];}
 for(const k of ['--profile','--device-id','--map','--map-sha256','--receipt-sha256','--executable-sha256'])need(typeof v[k]==='string','Missing migration provenance: '+k);
 const profile=path.resolve(v['--profile']);need(profile===v['--profile']&&path.basename(profile)==='profile','Original absolute native profile required');directory(profile);
 const installation=path.join(path.dirname(profile),'installation.json'),receiptBytes=read(installation,true,16384),receipt=JSON.parse(receiptBytes);
 need(hash(receiptBytes)===v['--receipt-sha256']&&receipt.kind==='aglit-computer-use-development-v1'&&receipt.profile===profile&&receipt.root===path.dirname(profile)&&Array.isArray(receipt.ports)&&receipt.ports.length===5&&receipt.ports.every(p=>Number.isInteger(p)&&p>1023&&p<65536),'Original installation receipt changed');directory(receipt.sourceRoot);
 need(hash(read(fs.realpathSync(receipt.executable),false,512*1024*1024))===v['--executable-sha256']&&receipt.sha256===v['--executable-sha256'],'Original native executable changed');
 const identityPath=path.join(profile,'installed-employee-identity.json'),identityBytes=read(identityPath,true,8192),identity=JSON.parse(identityBytes);
 const journalPath=path.join(profile,'installed-employee-identity-migration.json'),journalBytes=read(journalPath,true,8192),identityJournal=JSON.parse(journalBytes);
 need(identity.kind==='aglit-installed-employee-identity-v1'&&identity.version===1&&identity.deviceId===v['--device-id']&&identity.storageEmployeeId==='root-agent'&&identityJournal.state==='complete'&&identityJournal.employeeId===identity.employeeId&&identityJournal.deviceId===identity.deviceId&&identityJournal.deviceIdentityFingerprint===identity.deviceIdentityFingerprint,'Completed original installed identity required');
 const rsa=crypto.createPublicKey(read(path.join(profile,'app-rsa-key.pem'),true)).export({type:'spki',format:'der'});
 need(hash(rsa)===identity.deviceIdentityFingerprint,'Original device RSA identity changed');
 const mapPath=path.resolve(v['--map']);need(mapPath===v['--map'],'Absolute reviewed identity map required');const mapBytes=read(mapPath,true,1024*1024);need(hash(mapBytes)===v['--map-sha256'],'Reviewed identity map changed');const map=m.identities(JSON.parse(mapBytes)),own=map.get(identity.deviceId);
 need(own?.employeeId===identity.employeeId&&own.fingerprint===identity.deviceIdentityFingerprint,'Original local identity differs from installed map');
 const root=path.join(os.homedir(),'aglit-ai/folder-sync');directory(root);directory(path.join(root,'.profiles'));
 const fingerprint=hash(profile),indexPath=path.join(root,'.profiles',fingerprint+'.json'),indexBytes=read(indexPath),index=JSON.parse(indexBytes);need(Array.isArray(index)&&index.length<=256,'Bounded original folder index required');
 const writes=[],moves=[],nextIndex=JSON.parse(JSON.stringify(index)),seen=new Set();let folders=0,members=0;
 const add=(p,b)=>{const before=read(p);if(!before.equals(b))writes.push({path:p,before,after:b});};
 for(let i=0;i<index.length;i++){
  const e=index[i];need(e&&Object.keys(e).sort().join(',')==='employeeId,folderId'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(e.folderId)&&['root-agent',identity.employeeId].includes(e.employeeId),'Unexpected original folder index entry');
  need(!seen.has(e.employeeId+'/'+e.folderId),'Duplicate original folder index entry');seen.add(e.employeeId+'/'+e.folderId);
  if(v['--folder-id']&&e.folderId!==v['--folder-id'])continue;
  const base=path.join(root,e.employeeId,e.folderId),target=path.join(root,identity.employeeId,e.folderId);directory(base);directory(path.join(base,'state'));
  const configPath=path.join(base,'state/config.json'),record=JSON.parse(read(configPath));
  const updated=m.record(record,{profile:fingerprint,folderId:e.folderId,deviceId:identity.deviceId,employeeId:identity.employeeId},map);add(configPath,Buffer.from(JSON.stringify(updated)));
  const documentPath=path.join(base,'state/document.automerge');
  if(fs.existsSync(documentPath)){const result=m.document(read(documentPath),map);members+=result.members;add(documentPath,result.bytes);}
  if(base!==target){need(![receipt.sourceRoot,receipt.executable].some(p=>p===base||p.startsWith(base+path.sep)),'Original live source/executable requires qualified receipt relocation before namespace migration');need(!fs.existsSync(target),'Destination folder already exists; preserve both');const stat=fs.statSync(base);moves.push({from:base,to:target,dev:stat.dev,ino:stat.ino});nextIndex[i]={employeeId:identity.employeeId,folderId:e.folderId};}
  folders++;
 }
 need(folders>0,'Selected original folder is unavailable');if(JSON.stringify(index)!==JSON.stringify(nextIndex))writes.push({path:indexPath,before:indexBytes,after:Buffer.from(JSON.stringify(nextIndex))});
 const plan={kind:'aglit-folder-sync-employee-uuid-plan-v1',profile,deviceId:identity.deviceId,employeeId:identity.employeeId,receiptSha256:hash(receiptBytes),identitySha256:hash(identityBytes),identityJournalSha256:hash(journalBytes),mapSha256:hash(mapBytes),folders,members,moves,writes:writes.map(r=>({path:r.path,beforeSha256:hash(r.before),afterSha256:hash(r.after)}))};
 if(v['--paused-runtime-pid']){need(v['--stopped-runtime-pid']===undefined,'Select one original writer-exclusion mode');await paused(receipt,identity,v);plan.pausedNative={pid:Number(v['--paused-runtime-pid']),mainSha256:v['--runtime-main-sha256'],supervisorSha256:v['--runtime-supervisor-sha256']};}
 const planHash=hash(JSON.stringify(plan));
 if(v['--apply']){
  need(v['--expected-plan']===planHash,'Review the exact stopped-profile migration plan');
  const pid=Number(v['--stopped-runtime-pid']),quiet=()=>v['--paused-runtime-pid']?paused(receipt,identity,v):stopped(receipt,pid);await quiet();
  need(read(installation,true).equals(receiptBytes)&&read(identityPath,true).equals(identityBytes)&&read(journalPath,true).equals(journalBytes)&&read(mapPath,true).equals(mapBytes),'Original custody changed after preflight');
  const lock=path.join(root,'.profiles',fingerprint+'.employee-uuid.lock'),fd=fs.openSync(lock,'wx',0o600);
  try{
   fs.writeFileSync(fd,JSON.stringify({pid:process.pid,planHash}));const backup=path.join(path.dirname(profile),'contract-migrations','folder-sync-uuid-'+planHash);
   need(!fs.existsSync(backup),'Retained migration journal exists; review it before resuming');
   fs.mkdirSync(backup,{recursive:true,mode:0o700});directory(backup);
   fs.writeFileSync(path.join(backup,'plan.json'),JSON.stringify(plan),{flag:'wx',mode:0o600});
   for(let i=0;i<writes.length;i++)fs.writeFileSync(path.join(backup,i+'.before'),writes[i].before,{flag:'wx',mode:0o600});
   for(const r of writes)need(read(r.path).equals(r.before),'Original state changed after plan');
   for(const r of moves){const stat=fs.statSync(r.from);need(stat.dev===r.dev&&stat.ino===r.ino&&!fs.existsSync(r.to),'Original namespace changed');}
   await quiet();
   // Journal plus byte-exact preimages permit explicit recovery after any interrupted step.
   atomic(path.join(backup,'state.json'),Buffer.from(JSON.stringify({state:'applying',planHash})));
   for(const r of writes.filter(r=>r.path!==indexPath)){need(read(r.path).equals(r.before),'Concurrent folder writer');atomic(r.path,r.after);}
   for(const r of moves){
    fs.mkdirSync(path.dirname(r.to),{recursive:true,mode:0o700});directory(path.dirname(r.to));fs.renameSync(r.from,r.to);
    fs.writeFileSync(r.from,JSON.stringify({kind:'aglit-folder-sync-employee-moved-v1',target:r.to}),{flag:'wx',mode:0o600});
    const stat=fs.statSync(r.to);need(stat.dev===r.dev&&stat.ino===r.ino,'Original folder inode changed');
   }
   const last=writes.find(r=>r.path===indexPath);if(last){need(read(indexPath).equals(last.before),'Concurrent folder-index writer');atomic(indexPath,last.after);}
   for(const r of writes){const move=moves.find(m=>r.path.startsWith(m.from+path.sep));const final=move?move.to+r.path.slice(move.from.length):r.path;need(read(final).equals(r.after),'Migrated state readback failed');}
   atomic(path.join(backup,'state.json'),Buffer.from(JSON.stringify({state:'complete',planHash})));
  }finally{fs.closeSync(fd);fs.unlinkSync(lock);}
 }
 console.log(JSON.stringify({applied:!!v['--apply'],planHash,plan}));
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
