'use strict';
// Retire only the superseded global Nx v1 namespace. Current ABI/target v2
// caches, signed artifacts, source snapshots and unknown entries are preserved.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {artifactRoot}=require('./pipeline-build-workspace.cjs');
function requireCondition(ok,reason){if(!ok)throw Error(reason);}
function stamp(file,directory=false,privateMode=true){
 const s=fs.lstatSync(file,{bigint:true});
 requireCondition((directory?s.isDirectory():s.isFile())&&!s.isSymbolicLink()&&fs.realpathSync(file)===file&&s.uid===BigInt(process.getuid())&&!(s.mode&(privateMode?0o077n:0o022n))&&(directory||s.nlink===1n),'Private original cache custody required');
 return [s.dev,s.ino,s.size,s.mode,s.uid,s.nlink,s.mtimeNs,s.ctimeNs].map(String);
}
function same(file,expected,directory=false){requireCondition(JSON.stringify(stamp(file,directory))===JSON.stringify(expected),'Original legacy cache entry changed');}
function durable(file,value){
 const fd=fs.openSync(file,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);
 try{fs.writeFileSync(fd,JSON.stringify(value)+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
 const dir=fs.openSync(path.dirname(file),fs.constants.O_RDONLY);try{fs.fsyncSync(dir);}finally{fs.closeSync(dir);}
}
function free(root){const s=fs.statfsSync(root);return s.bavail*s.bsize;}
function noReferences(root){
 // sudo is noninteractive and uses only the device's existing native policy.
 const p=spawnSync('/usr/bin/sudo',['-n','/usr/sbin/lsof','-nP','+D',root,'-Fp'],{encoding:'utf8',timeout:15000,maxBuffer:262144});
 requireCondition(!p.error&&p.status===1&&!p.stdout.trim()&&!p.stderr.trim(),'Legacy cache native references are busy or unknown');
}
function entry(scope,hash,checkBudget){
 const dir=path.join(scope,hash),dirStamp=stamp(dir,true);
 requireCondition(fs.readdirSync(dir).sort().join(',')==='artifact.tar.gz,receipt.json','Unknown legacy cache contents');
 const receiptPath=path.join(dir,'receipt.json'),receiptStamp=stamp(receiptPath);
 requireCondition(BigInt(receiptStamp[2])<=2048n,'Unbounded legacy cache receipt');
 const r=JSON.parse(fs.readFileSync(receiptPath,'utf8'));
 requireCondition(Object.keys(r).sort().join(',')==='bytes,createdAt,inputHash,scope,sha256,version'&&r.version===1&&r.scope===path.basename(scope)&&r.inputHash===hash&&Number.isSafeInteger(r.bytes)&&r.bytes>0&&r.bytes<=2*1024**3&&typeof r.sha256==='string'&&/^[a-f0-9]{64}$/.test(r.sha256)&&Number.isSafeInteger(r.createdAt)&&r.createdAt>0,'Unknown legacy cache receipt');
 const blob=path.join(dir,'artifact.tar.gz'),blobStamp=stamp(blob);
 requireCondition(BigInt(blobStamp[2])===BigInt(r.bytes),'Legacy cache size changed');
 const fd=fs.openSync(blob,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW),digest=crypto.createHash('sha256'),buffer=Buffer.alloc(1024**2);
 try{let n;while((n=fs.readSync(fd,buffer,0,buffer.length,null))){checkBudget();digest.update(buffer.subarray(0,n));}}finally{fs.closeSync(fd);}
 requireCondition(digest.digest('hex')===r.sha256,'Legacy cache digest changed');
 same(blob,blobStamp);same(receiptPath,receiptStamp);same(dir,dirStamp,true);
 return {dir,dirStamp,receiptPath,receiptStamp,blob,blobStamp,receipt:r};
}
function retireLegacyNxCache({config,apply=false,assertIdle,maxEntries=64}){
 requireCondition(process.platform==='darwin'&&typeof assertIdle==='function'&&Number.isSafeInteger(maxEntries)&&maxEntries>0&&maxEntries<=256,'Bounded native legacy cache operation required');
 const base=artifactRoot(config),root=path.join(base,'cache','durable-nx-v1'),scope=path.join(root,process.platform+'-'+process.arch);
 const report={version:1,kind:'legacy-nx-v1-cache-retention',at:Date.now(),apply,root,scope,rows:[],freeBytesBefore:free(base)};
 if(!fs.existsSync(root)){report.reason='legacy-namespace-absent';return report;}
 // The historical cache container is 0755; it must remain owner-writable only.
 // The v1 namespace, entries, owner and evidence remain strictly private.
 stamp(path.join(base,'cache'),true,false);stamp(root,true);
 if(!fs.existsSync(scope)){report.reason='legacy-platform-absent';return report;}
 stamp(scope,true);
 for(const selected of [config.repo,config.stateDirectory,config.runnerDependencyRoot,config.compilerDependencyRoot,config.modelProxyCompilerRoot,config.operatorConfigRoot,config.runtimeRelease?.baselineRoot].filter(Boolean)){
  requireCondition(typeof selected==='string'&&path.isAbsolute(selected),'Unknown configured protection');
  const actual=fs.realpathSync(selected);
  requireCondition(actual!==root&&!actual.startsWith(root+path.sep),'Configured source, runtime or release cache pin is protected');
 }
 const started=performance.now(),checkBudget=()=>requireCondition(performance.now()-started<90000,'Legacy cache inspection budget exhausted');
 const lock=path.join(scope,'.owner.json'),owner={version:1,kind:'legacy-nx-cache-maintenance',pid:process.pid,nonce:crypto.randomBytes(16).toString('hex')};
 let owned=false,lockStamp,lockBytes,evidence;
 try{
  assertIdle();
  if(apply){
   // Deliberately not a Pipeline job receipt. Older writers reject this marker
   // as unknown; never remove/adopt another writer's existing owner marker.
   lockBytes=JSON.stringify(owner)+'\n';const fd=fs.openSync(lock,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);
   try{fs.writeFileSync(fd,lockBytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
   owned=true;lockStamp=stamp(lock);
   evidence=path.join(config.stateDirectory,'legacy-nx-cache-retention');
   if(!fs.existsSync(evidence))fs.mkdirSync(evidence,{mode:0o700});stamp(evidence,true);
  }else requireCondition(!fs.existsSync(lock),'Existing legacy cache owner is protected');
  const guard=()=>{checkBudget();assertIdle();if(apply){same(lock,lockStamp);requireCondition(fs.readFileSync(lock,'utf8')===lockBytes,'Legacy maintenance ownership changed');}else requireCondition(!fs.existsSync(lock),'Legacy cache acquired by another writer');};
  const names=fs.readdirSync(scope).sort();requireCondition(names.length<=10000,'Unbounded legacy namespace');
  const entries=[];let inspected=0;
  for(const name of names){
   if(name==='.owner.json'&&apply)continue;
   if(!/^[0-9]{1,20}$/.test(name)){report.rows.push({name,action:'preserved',reason:'unknown-entry'});continue;}
   if(inspected++>=maxEntries){report.rows.push({name,action:'deferred',reason:'batch-limit'});continue;}
   guard();
   try{entries.push(entry(scope,name,checkBudget));}catch{report.rows.push({name,action:'preserved',reason:'entry-custody-or-digest-unconfirmed'});}
  }
  noReferences(scope);guard();
  for(const item of entries){
   guard();same(item.dir,item.dirStamp,true);same(item.blob,item.blobStamp);same(item.receiptPath,item.receiptStamp);
   if(!apply){report.rows.push({name:item.receipt.inputHash,action:'would-retire-v1-cache',bytes:item.receipt.bytes});continue;}
   const stem=path.join(evidence,path.basename(scope)+'-'+item.receipt.inputHash+'-'+item.blobStamp[1]);
   if(fs.existsSync(stem+'-intent.json')){report.rows.push({name:item.receipt.inputHash,action:'preserved',reason:'prior-intent-requires-reconciliation'});continue;}
   const intent={version:1,state:'retiring',at:Date.now(),owner,entry:item};durable(stem+'-intent.json',intent);
   // Delete two exact files, never recursively follow or discard unknown data.
   guard();same(item.dir,item.dirStamp,true);same(item.blob,item.blobStamp);same(item.receiptPath,item.receiptStamp);
   fs.unlinkSync(item.blob);same(item.receiptPath,item.receiptStamp);fs.unlinkSync(item.receiptPath);fs.rmdirSync(item.dir);
   durable(stem+'-completed.json',{version:1,state:'completed',at:Date.now(),intent:stem+'-intent.json',path:item.dir});
   report.rows.push({name:item.receipt.inputHash,action:'retired-v1-cache',bytes:item.receipt.bytes});
  }
 }catch(error){report.reason=error.message;report.deferred=true;}
 finally{
  if(owned){same(lock,lockStamp);requireCondition(fs.readFileSync(lock,'utf8')===lockBytes,'Changed legacy maintenance marker preserved');fs.unlinkSync(lock);}
  report.freeBytesAfter=free(base);report.netFreeBytes=report.freeBytesAfter-report.freeBytesBefore;
  if(evidence)durable(path.join(evidence,'pass-'+Date.now()+'-'+owner.nonce+'.json'),report);
 }
 return report;
}
module.exports={retireLegacyNxCache};
