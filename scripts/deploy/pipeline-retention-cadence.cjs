'use strict';
// Scheduling evidence only: every collector still needs its original heavy
// lease, authenticated retirement authority and native/source safety checks.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const INTERVAL_MS=3600000;
const fields='attemptedAt,childPid,finishedAt,nextEligibleAt,outcome,ownerPid,sourceRoot,version';
function location(stateDirectory){
 if(typeof stateDirectory!=='string'||!path.isAbsolute(stateDirectory)||fs.realpathSync(stateDirectory)!==stateDirectory)throw Error('Canonical retention state required');
 const s=fs.lstatSync(stateDirectory);
 if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==process.getuid()||s.mode&0o077)throw Error('Private retention state required');
 return path.join(stateDirectory,'routine-retention-cadence.json');
}
function read(file){
 let s;try{s=fs.lstatSync(file);}catch(error){if(error.code==='ENOENT')return null;throw error;}
 if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.uid!==process.getuid()||s.mode&0o077||s.size<1||s.size>16384)throw Error('Unknown retention cadence evidence protected');
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{
  const held=fs.fstatSync(fd),buffer=Buffer.alloc(16385),length=fs.readSync(fd,buffer,0,buffer.length,0);
  if(length<1||length>16384||length!==held.size)throw Error('Bounded retention cadence evidence required');
  const bytes=buffer.subarray(0,length),after=fs.fstatSync(fd),named=fs.lstatSync(file);
  if(held.ino!==s.ino||held.dev!==s.dev||after.ino!==held.ino||after.size!==held.size||after.mtimeMs!==held.mtimeMs||named.ino!==held.ino||named.dev!==held.dev)throw Error('Retention cadence changed during read');
  const v=JSON.parse(bytes);
  if(!v||Object.keys(v).sort().join(',')!==fields||v.version!==1||!Number.isSafeInteger(v.attemptedAt)||v.attemptedAt<1||v.nextEligibleAt!==v.attemptedAt+INTERVAL_MS||!Number.isSafeInteger(v.ownerPid)||v.ownerPid<2||!Number.isSafeInteger(v.childPid)||v.childPid<2||typeof v.sourceRoot!=='string'||v.sourceRoot.length>4096||!path.isAbsolute(v.sourceRoot)||path.resolve(v.sourceRoot)!==v.sourceRoot||/[\r\n\0]/.test(v.sourceRoot)||!['running','completed','failed'].includes(v.outcome)||(v.outcome==='running'?v.finishedAt!==null:!Number.isSafeInteger(v.finishedAt)||v.finishedAt<v.attemptedAt))throw Error('Unknown retention cadence evidence protected');
  if(v.attemptedAt>Date.now()+60000)throw Error('Retention cadence clock is unavailable');
  return {value:v,bytes};
 }finally{fs.closeSync(fd);}
}
function routineRetentionDue(stateDirectory){
 const prior=read(location(stateDirectory));
 return !prior||Date.now()>=prior.value.nextEligibleAt;
}
function publish(file,value,expected){
 const prior=read(file);
 if(expected? !prior||!prior.bytes.equals(expected):prior!==null)throw Error('Original retention cadence changed');
 const temp=file+'.'+crypto.randomUUID()+'.tmp',bytes=Buffer.from(JSON.stringify(value)+'\n');
 const fd=fs.openSync(temp,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);
 let held,published=false;
 try{
  try{held=fs.fstatSync(fd);fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  // The original machine-heavy lease serializes writers. Never use a marker
  // PID to clear a lock or infer cleanup authority, including after a reboot.
  fs.renameSync(temp,file);published=true;
  const dir=fs.openSync(path.dirname(file),fs.constants.O_RDONLY|fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW);
  try{fs.fsyncSync(dir);}finally{fs.closeSync(dir);}
  return bytes;
 }finally{
  // Repeated publication failures must not accumulate another metadata pool.
  // Remove only this exact exclusive temporary inode; preserve unknown changes.
  if(!published&&held)try{
   const s=fs.lstatSync(temp);
   if(s.isFile()&&!s.isSymbolicLink()&&s.dev===held.dev&&s.ino===held.ino&&s.uid===process.getuid()&&s.nlink===1)fs.unlinkSync(temp);
  }catch(error){if(error.code!=='ENOENT')throw error;}
 }
}
function beginRoutineRetention(stateDirectory,sourceRoot,ownerPid){
 const file=location(stateDirectory),prior=read(file),now=Date.now();
 if(prior&&now<prior.value.nextEligibleAt)return null;
 if(typeof sourceRoot!=='string'||sourceRoot.length>4096||/[\r\n\0]/.test(sourceRoot)||!path.isAbsolute(sourceRoot)||path.resolve(sourceRoot)!==sourceRoot||fs.realpathSync(sourceRoot)!==sourceRoot||!Number.isSafeInteger(ownerPid)||ownerPid<2)throw Error('Original routine retention source required');
 const value={version:1,attemptedAt:now,nextEligibleAt:now+INTERVAL_MS,sourceRoot,ownerPid,childPid:process.pid,outcome:'running',finishedAt:null};
 // Reserve once before expensive work. Failures and interrupted attempts keep
 // the same hourly cooldown; busy lease acquisition never reaches this point.
 const bytes=publish(file,value,prior?.bytes);
 return {value,finish(outcome){
  if(!['completed','failed'].includes(outcome))throw Error('Known retention outcome required');
  publish(file,{...value,outcome,finishedAt:Date.now()},bytes);
 }};
}
module.exports={routineRetentionDue,beginRoutineRetention};
