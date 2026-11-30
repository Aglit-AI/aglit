'use strict';
// Electron's normal fs virtualizes ASARs; retention must inspect physical files.
const fs = process.versions.electron && process.type ? require('original-fs') : require('node:fs');
const os = require('node:os');
const path = require('node:path');
const MAX_TOTAL_BYTES = 5_000_000_000;
const TARGET_TOTAL_BYTES = 4_000_000_000;
const MAX_FILE_BYTES = 64 * 1024 ** 2;
const KEEP_FILE_BYTES = 8 * 1024 ** 2;
const ownedName = name => /^@aglit-ai(?:-(?:dev|development|staging|production))?$/.test(name) || /^Aglit(?: AI| Computer Use| Host Takeover| Account Rename| Cleanup| Development Setup)(?: \(Dev\))?$/.test(name) || /^Aglit-Workspace-Recovery-\d{8}$/.test(name);
const diagnostic = name => /\.(?:log|ansi)(?:[.-].*)?$/.test(name);
// Only disposable diagnostics are truncated. JSON, databases, source, credentials,
// captures and arbitrary build payloads count toward the budget but are not logs.
async function applyAglitLogBudget(options = {}) {
  const directory = path.resolve(options.directory || path.join(os.homedir(), 'Library/Logs'));
  const maxBytes = Math.min(options.maxBytes ?? MAX_TOTAL_BYTES, MAX_TOTAL_BYTES);
  const targetBytes = Math.min(options.targetBytes ?? TARGET_TOTAL_BYTES, maxBytes);
  const perFileBytes = options.perFileBytes ?? MAX_FILE_BYTES;
  const keepBytes = Math.min(options.keepBytes ?? KEEP_FILE_BYTES, perFileBytes);
  if (![maxBytes,targetBytes,perFileBytes,keepBytes].every(n=>Number.isSafeInteger(n)&&n>=0)) throw Error('Invalid diagnostic log budget');
  const result={maximumBytes:maxBytes,beforeBytes:0,afterBytes:0,truncated:0,complete:false,withinBudget:false};
  if (!fs.existsSync(directory)) return {...result,complete:true,withinBudget:true};
  if (fs.realpathSync(directory)!==directory) throw Error('Canonical log root required');
  const rootStat=fs.lstatSync(directory), uid=process.getuid?.();
  if (!rootStat.isDirectory() || (uid!==undefined&&rootStat.uid!==uid)) throw Error('Original user log root required');
  const files=[];let inspected=0;
  async function walk(p) {
    if(++inspected>300000)throw Error('Diagnostic inventory bound exceeded');
    const st=await fs.promises.lstat(p);
    if (st.isSymbolicLink()) return;
    if(st.dev!==rootStat.dev||(uid!==undefined&&st.uid!==uid))throw Error('Unqualified log owner or volume');
    if(st.isDirectory()){for(const n of await fs.promises.readdir(p))await walk(path.join(p,n));return;}
    if(!st.isFile())return;
    files.push({path:p,st,bytes:Math.max(st.size,(st.blocks||0)*512),eligible:st.nlink===1&&diagnostic(path.basename(p))});
  }
  async function crop(file,remaining) {
    const fd=await fs.promises.open(file.path,fs.constants.O_RDWR|(fs.constants.O_NOFOLLOW||0));
    try {
      const st=await fd.stat(),named=await fs.promises.lstat(file.path);
      if(!st.isFile()||st.nlink!==1||st.ino!==file.st.ino||st.dev!==file.st.dev||named.ino!==st.ino||named.dev!==st.dev||(uid!==undefined&&st.uid!==uid))throw Error('Diagnostic inode changed');
      const length=Math.min(st.size,remaining),buffer=Buffer.alloc(length);let read=0;
      while(read<length){const {bytesRead:n}=await fd.read(buffer,read,length-read,st.size-length+read);if(!n)break;read+=n;}
      // Keep the inode held by native writers. These are disposable diagnostics.
      await fd.truncate(0);let written=0;
      while(written<read){const {bytesWritten:n}=await fd.write(buffer,written,read-written,written);if(!n)throw Error('Diagnostic write stopped');written+=n;}
      const after=await fd.stat();result.truncated++;file.bytes=Math.max(after.size,(after.blocks||0)*512);
    } finally {await fd.close();}
  }
  {
    for(const name of await fs.promises.readdir(directory))if(ownedName(name))await walk(path.join(directory,name));
    result.beforeBytes=files.reduce((n,f)=>n+f.bytes,0);
    for(const file of files)if(file.eligible&&file.st.size>perFileBytes)await crop(file,keepBytes);
    let total=files.reduce((n,f)=>n+f.bytes,0);
    if(total>targetBytes)for(const file of files.filter(f=>f.eligible).sort((a,b)=>a.st.mtimeMs-b.st.mtimeMs)){
      if(total<=targetBytes)break;
      const before=file.bytes;await crop(file,Math.min(keepBytes,Math.max(0,file.bytes-(total-targetBytes))));total-=before-file.bytes;
    }
    result.afterBytes=files.reduce((n,f)=>n+f.bytes,0);result.complete=true;result.withinBudget=result.afterBytes<=maxBytes;
    if(!result.withinBudget)result.deferred='non-diagnostic-payload-needs-owner-retirement';
    return result;
  }
}
// A long-running process coalesces its own rotation/timer requests. In-place
// diagnostic cropping is idempotent across applications; no persistent lock can
// strand retention after a crash. Async traversal keeps the UI responsive.
const running=globalThis[Symbol.for('ai.aglit.diagnostic-log-budget.running')] ||= new Map();
function enforceAglitLogBudget(options={}) {
 const key=JSON.stringify([options.directory||path.join(os.homedir(),'Library/Logs'),options.maxBytes,options.targetBytes,options.perFileBytes,options.keepBytes]);
 if(running.has(key))return running.get(key);
 const startedAt=Date.now();reportLogBudget(options,{phase:'scanning',startedAt});
 const work=applyAglitLogBudget(options).then(result=>{reportLogBudget(options,{phase:'complete',startedAt,finishedAt:Date.now(),...result});return result;},error=>{reportLogBudget(options,{phase:'error',startedAt,errorCode:error.code||error.name,reason:['Invalid diagnostic log budget','Canonical log root required','Original user log root required','Diagnostic inventory bound exceeded','Unqualified log owner or volume','Diagnostic inode changed','Diagnostic write stopped'].includes(error.message)?error.message:undefined});throw error;}).finally(()=>running.delete(key));running.set(key,work);return work;
}
function reportLogBudget(options,value) {
 // A single bounded local health record makes a failed diagnostic policy visible;
 // never copy log content, credentials or session data into this record.
 const directory=path.resolve(options.directory||path.join(os.homedir(),'Library/Logs'));
 let temporary;
 try {
  if(!fs.existsSync(directory)||fs.realpathSync(directory)!==directory)return;
  const st=fs.lstatSync(directory);if(!st.isDirectory()||(process.getuid&&st.uid!==process.getuid()))return;
  const file=path.join(directory,'.aglit-diagnostic-budget.json');
  if(fs.existsSync(file)){const old=fs.lstatSync(file);if(!old.isFile()||old.isSymbolicLink()||old.nlink!==1||(process.getuid&&old.uid!==process.getuid()))return;}
  temporary=file+'.'+process.pid+'.'+require('node:crypto').randomUUID()+'.tmp';
  fs.writeFileSync(temporary,JSON.stringify({kind:'aglit-diagnostic-log-budget-v1',ownerPid:process.pid,...value})+'\n',{flag:'wx',mode:0o600});fs.renameSync(temporary,file);temporary=undefined;
 } catch {} finally {if(temporary)try{fs.unlinkSync(temporary);}catch{}}
}
function startAglitLogBudget(options={}) {
 const scopes=globalThis[Symbol.for('ai.aglit.diagnostic-log-budget.started')] ||= new Map();
 const key=path.resolve(options.directory||path.join(os.homedir(),'Library/Logs'));
 if(scopes.has(key))return scopes.get(key);
 const run=()=>{void enforceAglitLogBudget(options).catch(()=>{});};
 // Every pass lstats every file under the owned log roots (tens of thousands on a busy
 // host), in every running app. A 5 GB cap does not need minute-level enforcement.
 const initial=setTimeout(run,60000);initial.unref?.();const interval=setInterval(run,30*60000);interval.unref?.();
 const owner={stop(){clearTimeout(initial);clearInterval(interval);scopes.delete(key);}};
 scopes.set(key,owner);reportLogBudget(options,{phase:'scheduled',startedAt:Date.now()});return owner;
}
module.exports={enforceAglitLogBudget,startAglitLogBudget,ownedName,MAX_TOTAL_BYTES,TARGET_TOTAL_BYTES};
