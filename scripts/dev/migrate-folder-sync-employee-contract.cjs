#!/usr/bin/env node
'use strict';
// One-time operator migration; never imported by the running synchronization engine.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),net=require('node:net');
const migration=require('../../packages/desktop-app/api/src/services/devices/folder-sync-contract-migration.cjs');
const hash=value=>crypto.createHash('sha256').update(value).digest('hex');
function need(value,message){if(!value)throw Error(message);}
function read(file,limit=64*1024*1024){
 const before=fs.lstatSync(file);need(before.isFile()&&!before.isSymbolicLink()&&before.nlink===1&&before.size<=limit,'Original bounded regular migration file required');
 if(process.getuid)need(before.uid===process.getuid(),'Original migration file owner required');
 const bytes=fs.readFileSync(file),after=fs.lstatSync(file);
 need(before.dev===after.dev&&before.ino===after.ino&&before.size===bytes.length&&before.mtimeMs===after.mtimeMs,'Migration input changed');
 return bytes;
}
function originalDirectory(file){
 need(path.isAbsolute(file)&&fs.realpathSync(file)===file,'Original absolute migration directory required');
 for(let at=file;;at=path.dirname(at)){const s=fs.lstatSync(at);need(s.isDirectory()&&!s.isSymbolicLink(),'Migration directory links are not supported');if(path.dirname(at)===at)break;}
 if(process.getuid)need(fs.statSync(file).uid===process.getuid(),'Original migration directory owner required');
}
async function stopped(receipt,pid){
 need(Number.isSafeInteger(pid)&&pid>0,'Original stopped runtime PID required');
 try{process.kill(pid,0);throw Error('Stop the original runtime before applying migration');}catch(error){if(error.code!=='ESRCH')throw error;}
 need(Array.isArray(receipt.ports)&&receipt.ports.length>0&&receipt.ports.every(p=>Number.isInteger(p)&&p>0&&p<65536),'Original runtime ports required');
 for(const port of receipt.ports)await new Promise((resolve,reject)=>{
  const socket=net.connect({host:'127.0.0.1',port});socket.setTimeout(1000);
  socket.once('connect',()=>{socket.destroy();reject(Error('Original runtime port is still active'));});
  socket.once('error',error=>{socket.destroy();if(error.code==='ECONNREFUSED')resolve();else reject(error);});
  socket.once('timeout',()=>{socket.destroy();reject(Error('Could not prove original runtime stopped'));});
 });
}
async function main(){
 const args=process.argv.slice(2),values={};
 for(let i=0;i<args.length;i++){const key=args[i];need(['--profile','--device-id','--stopped-runtime-pid','--expected-plan','--apply'].includes(key)&&values[key]===undefined,'Unknown or duplicate migration option');values[key]=key==='--apply'?true:args[++i];}
 need(typeof values['--profile']==='string'&&typeof values['--device-id']==='string','Explicit original profile and verified device ID required');
 const profile=path.resolve(values['--profile']);originalDirectory(profile);need(path.basename(profile)==='profile','Original development profile required');
 const source=path.resolve(__dirname,'../..'),installation=path.join(path.dirname(profile),'installation.json'),receipt=JSON.parse(read(installation,16384));
 need(receipt.kind==='aglit-computer-use-development-v1'&&receipt.root===path.dirname(profile)&&receipt.profile===profile&&receipt.sourceRoot===source,'Original development installation/source binding required');
 const root=path.join(os.homedir(),'aglit-ai','folder-sync');originalDirectory(root);
 const fingerprint=hash(profile),indexPath=path.join(root,'.profiles',fingerprint+'.json'),indexBytes=read(indexPath,65536),index=JSON.parse(indexBytes);
 need(Array.isArray(index)&&index.length<=256,'Bounded original folder index required');
 const changed=[],seen=new Set();let members=0,documents=0;
 for(const entry of index){
  need(Object.keys(entry).every(k=>['employeeId','folderId'].includes(k))&&typeof entry.employeeId==='string'&&typeof entry.folderId==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(entry.employeeId)&&/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(entry.folderId),'Original folder namespace required');
  const base=path.join(root,entry.employeeId,entry.folderId);originalDirectory(base);const state=path.join(base,'state');originalDirectory(state);
  need(!seen.has(state),'Duplicate folder index entry');seen.add(state);
  const config=path.join(state,'config.json'),bytes=read(config,1024*1024),record=JSON.parse(bytes);
  const next=migration.record(record,{profile:fingerprint,...entry,deviceId:values['--device-id']});
  const configBytes=Buffer.from(JSON.stringify(next));
  if(JSON.stringify(next)!==JSON.stringify(record))changed.push({file:config,before:bytes,after:configBytes});
  const doc=path.join(state,'document.automerge');
  if(fs.existsSync(doc)){const bytes=read(doc),result=migration.document(bytes);documents++;members+=result.members;if(result.members)changed.push({file:doc,before:bytes,after:result.bytes});}
 }
 const plan={kind:'aglit-folder-sync-employee-contract-plan-v1',profile,source,deviceId:values['--device-id'],indexSha256:hash(indexBytes),files:changed.map(row=>({file:row.file,before:hash(row.before),after:hash(row.after)})),members,documents};
 const planHash=hash(JSON.stringify(plan));
 if(values['--apply']){
  need(false,'Unique employee identity mapping is not established; field-rename migration is dry-run only');
  need(values['--expected-plan']===planHash,'Review the exact dry-run plan before applying');
  await stopped(receipt,Number(values['--stopped-runtime-pid']));
  need(read(installation,16384).equals(Buffer.from(JSON.stringify(receipt)))||JSON.stringify(JSON.parse(read(installation,16384)))===JSON.stringify(receipt),'Installation changed');
  need(read(indexPath,65536).equals(indexBytes),'Folder index changed');
  for(const row of changed)need(read(row.file).equals(row.before),'Folder state changed after preflight');
  const backup=path.join(path.dirname(profile),'contract-migrations','folder-sync-'+planHash);
  fs.mkdirSync(path.dirname(backup),{recursive:true,mode:0o700});
  if(changed.length){fs.mkdirSync(backup,{mode:0o700});originalDirectory(backup);
   for(let i=0;i<changed.length;i++)fs.writeFileSync(path.join(backup,i+'.before'),changed[i].before,{flag:'wx',mode:0o600});
   fs.writeFileSync(path.join(backup,'plan.json'),JSON.stringify(plan),{flag:'wx',mode:0o600});
   // All backups exist before the first replacement. Every row is checked again.
   for(const row of changed){
    await stopped(receipt,Number(values['--stopped-runtime-pid']));need(read(row.file).equals(row.before),'Concurrent folder-state writer; backups retained');
    const temp=path.join(path.dirname(row.file),'.sync-contract-'+crypto.randomUUID());
    try{fs.writeFileSync(temp,row.after,{flag:'wx',mode:0o600});fs.renameSync(temp,row.file);}finally{try{fs.unlinkSync(temp);}catch(error){if(error.code!=='ENOENT')throw error;}}
   }
  }
 }
 console.log(JSON.stringify({applied:!!values['--apply'],planHash,changedFiles:changed.length,members,documents,files:plan.files}));
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
