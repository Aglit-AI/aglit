'use strict';
const fs = require('node:fs');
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
function enforceAglitLogBudget(options = {}) {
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
  const lock=path.join(directory,'.aglit-diagnostic-budget.lock');
  try {fs.mkdirSync(lock,{mode:0o700});} catch(error) {if(error.code==='EEXIST')return {...result,deferred:'another-budget-owner'};throw error;}
  const files=[];let inspected=0;
  function walk(p) {
    if(++inspected>300000)throw Error('Diagnostic inventory bound exceeded');
    const st=fs.lstatSync(p);
    if (st.isSymbolicLink()) return;
    if(st.dev!==rootStat.dev||(uid!==undefined&&st.uid!==uid))throw Error('Unqualified log owner or volume');
    if(st.isDirectory()){for(const n of fs.readdirSync(p))walk(path.join(p,n));return;}
    if(!st.isFile())return;
    files.push({path:p,st,bytes:Math.max(st.size,(st.blocks||0)*512),eligible:st.nlink===1&&diagnostic(path.basename(p))});
  }
  function crop(file,remaining) {
    const fd=fs.openSync(file.path,fs.constants.O_RDWR|(fs.constants.O_NOFOLLOW||0));
    try {
      const st=fs.fstatSync(fd),named=fs.lstatSync(file.path);
      if(!st.isFile()||st.nlink!==1||st.ino!==file.st.ino||st.dev!==file.st.dev||named.ino!==st.ino||named.dev!==st.dev||(uid!==undefined&&st.uid!==uid))throw Error('Diagnostic inode changed');
      const length=Math.min(st.size,remaining),buffer=Buffer.alloc(length);
      let read=0;
      while(read<length){const n=fs.readSync(fd,buffer,read,length-read,st.size-length+read);if(!n)break;read+=n;}
      // Preserve the inode held by launchd/native writers; never unlink an active log.
      fs.ftruncateSync(fd,0);let written=0;
      while(written<read)written+=fs.writeSync(fd,buffer,written,read-written,written);
      const after=fs.fstatSync(fd);result.truncated++;
      file.bytes=Math.max(after.size,(after.blocks||0)*512);
    } finally {fs.closeSync(fd);}
  }
  try {
    for(const name of fs.readdirSync(directory))if(ownedName(name))walk(path.join(directory,name));
    result.beforeBytes=files.reduce((n,f)=>n+f.bytes,0);
    for(const file of files)if(file.eligible&&file.st.size>perFileBytes)crop(file,keepBytes);
    let total=files.reduce((n,f)=>n+f.bytes,0);
    if(total>targetBytes)for(const file of files.filter(f=>f.eligible).sort((a,b)=>a.st.mtimeMs-b.st.mtimeMs)){
      if(total<=targetBytes)break;
      const before=file.bytes;crop(file,Math.min(keepBytes,Math.max(0,file.bytes-(total-targetBytes))));total-=before-file.bytes;
    }
    result.afterBytes=files.reduce((n,f)=>n+f.bytes,0);result.complete=true;result.withinBudget=result.afterBytes<=maxBytes;
    if(!result.withinBudget)result.deferred='non-diagnostic-payload-needs-owner-retirement';
    return result;
  } finally {fs.rmdirSync(lock);}
}
module.exports={enforceAglitLogBudget,ownedName,MAX_TOTAL_BYTES,TARGET_TOTAL_BYTES};
