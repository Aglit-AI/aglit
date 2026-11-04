'use strict';
// Best-effort disposal of one producer's own expanded staging. Never collects a
// pool, touches archives, adopts an old operation, or changes release admission.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{spawnSync}=require('node:child_process');
const files=require('./package-receipt-files.cjs');
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
function manifest(root){
 const rows=[];let bytes=0;
 function visit(file){
  const s=fs.lstatSync(file,{bigint:true}),relative=path.relative(root,file);
  files.need(s.uid===BigInt(process.getuid())&&!s.isSocket()&&!s.isFIFO()&&!s.isBlockDevice()&&!s.isCharacterDevice(),'Owned expanded staging required');
  const row={path:relative,identity:[s.dev,s.ino,s.mode,s.uid,s.gid,s.nlink,s.size,s.mtimeNs,s.ctimeNs].map(String)};
  if(s.isDirectory()){row.kind='directory';rows.push(row);for(const name of fs.readdirSync(file).sort())visit(path.join(file,name));}
  else if(s.isSymbolicLink()){row.kind='symlink';row.target=fs.readlinkSync(file);rows.push(row);}
  else{files.need(s.isFile()&&s.nlink===1n,'Regular unshared expanded staging required');row.kind='file';const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{const hash=crypto.createHash('sha256'),buffer=Buffer.alloc(1024*1024);let n;while((n=fs.readSync(fd,buffer,0,buffer.length,null))){hash.update(buffer.subarray(0,n));bytes+=n;}row.sha256=hash.digest('hex');files.need(equal(row.identity,[...['dev','ino','mode','uid','gid','nlink','size','mtimeNs','ctimeNs']].map(k=>String(fs.fstatSync(fd,{bigint:true})[k]))),'Expanded staging changed');}finally{fs.closeSync(fd);}rows.push(row);}
  files.need(rows.length<=200000,'Expanded staging inventory bound reached');
 }
 visit(root);return {rows,bytes};
}
function nativeReaders(root){
 const ps=spawnSync('/bin/ps',['-axo','pid=,args='],{encoding:'utf8',timeout:10000,maxBuffer:16*1024*1024});
 const open=spawnSync('/usr/sbin/lsof',['-nP','-Fpn','+D',root],{encoding:'utf8',timeout:30000,maxBuffer:64*1024*1024});
 files.need(!ps.error&&ps.status===0&&!ps.stderr&&!open.error&&(open.status===0||open.status===1&&!open.stdout)&&!open.stderr,'Expanded staging native inventory unavailable');
 for(const line of ps.stdout.split('\n')){const row=/^\s*(\d+)\s+(.*)$/.exec(line);if(row&&Number(row[1])!==process.pid)files.need(!row[2].includes(root),'Expanded staging process remains active');}
 let pid;for(const line of open.stdout.split('\n')){if(line[0]==='p')pid=Number(line.slice(1));if(line[0]==='n'&&pid!==process.pid){const name=line.slice(1);files.need(name!==root&&!name.startsWith(root+path.sep),'Expanded staging has a native reader');}}
}
async function finish(capsule){
 let lock;
 try{
  files.need(process.platform==='darwin','Original Mac producer required');
  const read=name=>{const held=files.read(path.join(capsule,name));files.need(held,'Original producer evidence required');return {held,value:JSON.parse(held.bytes)};};
  const operation=read('operation.json'),o=operation.value;
  files.need(o.kind==='aglit-native-package-build-operation-v1'&&o.state==='built'&&o.owner?.pid===process.pid&&o.packageName==='desktop-app'&&o.platform==='mac','Only this successful producer owns disposal');
  const allocations=require('./package-output-allocation.cjs'),a=allocations.original(capsule,o.allocationSha256);
  files.need(a.id===o.id&&a.sourceRoot===o.sourceRoot&&a.outputs.outputDirectory===o.plannedOutputs.outputDirectory,'Original expanded allocation differs');allocations.unchanged(a);files.need(require('./package-build-receipt.cjs').sourceHead(o.sourceRoot)===o.source,'Original producer source advanced');
  const lifecycle=require('./package-output-lifecycle.cjs'),context=lifecycle.frozenContext(capsule,o.sourceRoot);
  const closed=()=>{const native=JSON.parse(files.read(path.join(context.execution,'root.json')).bytes);files.need(native.state==='closed'&&native.nativeRecordedProcessGroupsClosedVerified===true&&native.nativeDescendantClosureVerified===false&&lifecycle.inspectGroups(context).closed===true,'Native producer groups remain open');const uses=require('./package-output-use.cjs').inspectUses(capsule);files.need(uses.complete===true&&uses.active.length===0&&uses.unknownReaders.length===0,'Expanded staging input custody unresolved');};
  closed();
  const built=read('built-package-receipt.json');files.need(built.held.sha256===o.builtReceiptSha256,'Original archive receipt changed');
  const b=built.value;files.need(b.source===o.source&&b.directory===a.outputs.outputDirectory&&b.platform==='mac','Original signed archive required');
  // This existing inspector verifies ZIP/DMG content and native signatures. Its
  // registered input scope closes before the exclusive disposal lock is held.
  require('./pipeline-disk-budget.cjs').assertBuildCapacity({releasePipelineDirectory:a.artifactRoot,artifactDirectory:a.outputs.outputDirectory,stateDirectory:capsule});
  const receipt=require('./github-package-release.cjs').inspect(b.directory,o.packageName,'mac',b.version,o.source,'signed');
  files.need(equal(receipt.assets.map(({name,size,sha256})=>({name,size,sha256})),b.assets),'Signed archives differ from producer receipt');
  lock=require('./package-output-use.cjs').lock(capsule);closed();
  const root=path.join(a.outputs.outputDirectory,'mac-arm64');files.canonical(root);files.directory(root,true);
  files.need(equal(fs.readdirSync(root),['Aglit AI.app']),'Unknown expanded staging entry');
  const component={id:files.hash('artifacts/mac-arm64'),role:'artifacts/mac-arm64',path:root,kind:'directory'},references=require('./package-output-references.cjs');
  const snapshot=references.snapshot({allocation:a,component,operationRoot:path.dirname(capsule)});files.need(snapshot.complete===true&&snapshot.matches.length===0,'Current, rollback, pending or unknown input preserves staging');
  const before=manifest(root),freeBefore=fs.statfsSync(root),ledger=path.join(capsule,'expanded-stage-disposal.json');files.need(!fs.existsSync(ledger),'Expanded staging disposal already recorded');
  const revalidate=()=>{lock.assertHeld();closed();allocations.unchanged(a);files.need(require('./package-build-receipt.cjs').sourceHead(o.sourceRoot)===o.source,'Original producer source advanced');files.unchanged(path.join(capsule,'operation.json'),operation.held);files.unchanged(path.join(capsule,'built-package-receipt.json'),built.held);const fresh=references.assertUnchanged(snapshot);files.need(fresh.complete===true&&fresh.matches.length===0,'Expanded staging gained a protected reference');nativeReaders(root);};
  revalidate();files.need(equal(before,manifest(root)),'Expanded staging changed before disposal');revalidate();
  const intent={kind:'aglit-owned-expanded-stage-disposal-v1',operationId:o.id,source:o.source,path:root,archiveReceiptSha256:built.held.sha256,manifestSha256:files.hash(JSON.stringify(before)),logicalBytes:before.bytes,observedAt:Date.now(),historicalCustodyClaim:false};
  files.exclusive(path.join(capsule,'expanded-stage-disposal-manifest.json'),JSON.stringify(before)+'\n');
  files.exclusive(path.join(capsule,'expanded-stage-disposal-intent.json'),JSON.stringify(intent)+'\n');
  revalidate();
  fs.rmSync(root,{recursive:true,force:false});files.syncDirectory(path.dirname(root));
  const after=fs.statfsSync(path.dirname(root));const result={...intent,disposition:'removed',observedFreeDeltaBytes:after.bavail*after.bsize-freeBefore.bavail*freeBefore.bsize,uniqueReclaimedBytes:null};files.exclusive(ledger,JSON.stringify(result)+'\n');return result;
 }catch(error){return {disposition:'preserved',reason:String(error.message).slice(0,200),releaseAdmissionChanged:false};}
 finally{try{lock?.close();}catch{/* Disposal never changes successful release admission. */}}
}
module.exports={finish};
