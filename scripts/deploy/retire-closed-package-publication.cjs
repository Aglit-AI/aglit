#!/usr/bin/env node
'use strict';
// Reconcile a terminal failed Mac publication copy. Original build
// bytes, source, public releases, and all publication/recovery records survive.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {execFileSync}=require('node:child_process');
const files=require('./package-receipt-files.cjs');
const contract=require('./github-package-contract.cjs');
const need=(x,s)=>{if(!x)throw Error(s);};
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const stat=p=>fs.lstatSync(p,{bigint:true});
const identity=s=>[s.dev,s.ino,s.mode,s.uid,s.gid,s.nlink,s.size,s.birthtimeNs,s.mtimeNs,s.ctimeNs].map(String);
const directoryIdentity=s=>[s.dev,s.ino,s.mode,s.uid,s.gid,s.birthtimeNs].map(String);
const json=x=>Buffer.from(JSON.stringify(x)+'\n');
function command(p,a,max=33554432){return execFileSync(p,a,{encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:15000,maxBuffer:max,env:{PATH:process.env.PATH,LC_ALL:'C',LANG:'C',GIT_OPTIONAL_LOCKS:'0',GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0'}});}
async function retire(id,apply=false,windowsOptions){
 if(process.platform==='win32'){
  if(windowsOptions)return require('./retire-closed-windows-package-publication.cjs').retire({stageId:id,apply,...windowsOptions});
  need(!apply,'Exact Windows operation, original queue and host bindings required');
  return require('./inspect-closed-windows-package-publication.cjs').inspect(id);
 }
 need(process.platform==='darwin'&&process.arch==='arm64'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id),'Exact native Mac stage required');
 const root=path.join(os.homedir(),'.aglit-ai/release-artifacts/.package-publication-staging'),capsule=path.join(root,id),file=path.join(capsule,'operation.json');
 files.directory(root,true);files.directory(capsule,true);
 const original=files.read(file);need(original,'Original stage required');const r=JSON.parse(original.bytes);
 need(r.kind==='aglit-package-publication-stage-v1'&&r.version===1&&r.id===id&&r.platform==='mac'&&['attention','cleanup-deferred'].includes(r.state)&&!r.deleteIntentSha256&&!r.completionSha256,'Unmodified terminal stage required');
 need(['desktop-app','host-app'].includes(r.packageName)&&/^[a-f0-9]{40}$/.test(r.requestedSource)&&r.sourceRevision===r.requestedSource,'Original source binding required');
 need(r.workspace===path.join(r.sourceRoot,'release','github-stage-'+id)&&r.output===path.join(r.workspace,'artifacts')&&r.originalDirectory!==r.output,'Original private copy required');
 const unsealed=r.assets===undefined&&r.outputFiles===undefined;
 const expected=unsealed?contract.assetNames(r.releaseVersion,'mac',r.packageName):contract.releaseAssetNames(r.releaseVersion,'mac',r.packageName);
 if(unsealed)need(Array.isArray(r.originalAssets)&&same(r.originalAssets.map(a=>a.name),expected),'Original copied input custody required');
 else need(Array.isArray(r.assets)&&same(r.assets.map(a=>a.name),expected)&&Array.isArray(r.outputFiles)&&same(r.outputFiles.map(a=>a.name),expected)&&r.outputFiles.every((v,i)=>v.size===r.assets[i].size&&v.sha256===r.assets[i].sha256&&Array.isArray(v.identity)),'Original sealed file custody required');
 need(r.nativeChildren.length>0&&r.nativeChildren.length<=32&&r.nativeChildren.every(c=>Number.isSafeInteger(c.pid)&&c.pid>1&&Number.isSafeInteger(c.status)&&c.status>=0&&c.status<=255&&!c.signal&&!c.error&&c.isolatedProcessGroup===true&&c.groupAbsent===true)&&r.nativeChildren.some(c=>c.status>0),'Original failed native closure required');
 const stateFile=path.join(path.dirname(r.sourceRoot),'state.json'),stateOriginal=files.read(stateFile);need(stateOriginal,'Original Package CD closure required');const state=JSON.parse(stateOriginal.bytes);
 need(state.sha===r.requestedSource&&state.phase==='attention'&&state.failureCommandClosed===true&&state.execution?.attempts?.some(a=>a.stepId==='canary'&&a.status==='blocked'&&a.exitCode>0&&a.signal===null&&Date.parse(a.startedAt)<=Date.parse(r.createdAt)&&Date.parse(a.completedAt)>=Date.parse(r.createdAt)),'Actual original failed command required');
 const hardware=/"IOPlatformUUID"\s*=\s*"([A-Fa-f0-9-]{36})"/.exec(command('/usr/sbin/ioreg',['-rd1','-c','IOPlatformExpertDevice']))?.[1];
 need(hardware?.toUpperCase()===r.device.hardware&&r.device.uid===process.getuid(),'Original physical device required');
 const volume=JSON.parse(command('/usr/bin/python3',[path.join(__dirname,'pipeline-output-volume.py'),r.sourceRoot])).volumeUuid;need(volume===r.device.volume,'Original native volume required');
 // macOS can renumber st_dev after reboot; the original stable volume UUID
 // above remains authoritative. All other native identity fields stay exact.
 const sourceDevice=String(stat(r.sourceRoot).dev),recordedDevice=r.sourceIdentity?.[0];
 const sameRecordedIdentity=(actual,expected)=>Array.isArray(expected)&&actual.length===expected.length&&actual[0]===sourceDevice&&expected[0]===recordedDevice&&same(actual.slice(1),expected.slice(1));
 const sameOutputIdentity=(actual,expected)=>unsealed?same(actual,expected):sameRecordedIdentity(actual,expected);
 for(const [leaf,digest]of Object.entries(r.tooling))need(path.basename(leaf)===leaf&&files.hash(Buffer.from(command('git',['-C',r.sourceRoot,'show',r.sourceRevision+':scripts/deploy/'+leaf])))===digest,'Original tooling differs');
 function recheck(names){
  files.unchanged(file,original);files.unchanged(stateFile,stateOriginal);
  for(const [p,id]of [[r.sourceRoot,r.sourceIdentity],[r.workspace,r.workspaceIdentity],[r.output,r.outputIdentity]]){files.directory(p,p!==r.sourceRoot);need(sameRecordedIdentity(directoryIdentity(stat(p)),id),'Original directory identity changed');}
  need(command('git',['-C',r.sourceRoot,'rev-parse','HEAD']).trim()===r.sourceRevision,'Original source changed');
  need(same(fs.readdirSync(r.output).sort(),names.slice().sort()),'Unknown copied output protected');
  const rows=command('/bin/ps',['-axo','pid=,ppid=,pgid=,uid=,lstart=,command=']).split('\n').filter(Boolean).map(line=>{const m=/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(-?\d+)\s+(\S+\s+\S+\s+\S+\s+\S+\s+\S+)\s+(.+)$/.exec(line);need(m,'Incomplete process census');return{pid:Number(m[1]),group:Number(m[3]),birth:m[5],command:m[6]};});
  need(!rows.some(p=>p.pid===r.owner.pid&&p.birth===r.owner.birth),'Original publisher remains live');
  need(!rows.some(p=>r.nativeChildren.some(c=>p.pid===c.pid||p.group===c.pid)),'Original command group remains live');
  need(!rows.some(p=>p.pid!==process.pid&&p.command.includes(r.workspace)),'Stage process reference protects payload');
  let pid;for(const line of command('/usr/sbin/lsof',['-nP','-Fpn']).split('\n').filter(Boolean)){if(line[0]==='p'){need(/^p\d+$/.test(line),'Incomplete open census');pid=Number(line.slice(1));}else if(line[0]==='n'){need(pid!==undefined,'Missing native reference owner');const p=line.slice(1);need(pid===process.pid||p!==r.workspace&&!p.startsWith(r.workspace+path.sep),'Open stage reference protects payload');}}
 }
 recheck(expected);
 const held=await files.holdAssets(r.output,expected,2147483648);
 try{
  const assets=unsealed?r.originalAssets:r.assets;
  need(same(held.assets,assets),'Original copied bytes changed');
  const outputFiles=unsealed?held.assets.map(v=>({...v,identity:identity(stat(path.join(r.output,v.name)))})):r.outputFiles;
  need(outputFiles.every(v=>sameOutputIdentity(identity(stat(path.join(r.output,v.name))),v.identity)),'Original copied metadata changed');held.assertUnchanged();recheck(expected);
  const result={kind:'aglit-closed-failed-publication-reconciliation-v1',id,originalOperationSha256:original.sha256,originalCommandSha256:stateOriginal.sha256,assets,unsealedCopy:unsealed,historicalDescendantClosureVerified:false,publicPublicationClaimed:false};
  if(!apply)return {...result,disposition:'eligible'};
  const lock=path.join(root,'.admission-lock');files.exclusiveDirectory(lock);let locked=true;
  const ownerFile=path.join(lock,'owner.json');files.exclusive(ownerFile,json({kind:'aglit-publication-admission-v1',pid:process.pid}));const owner=files.read(ownerFile);
  try{
   recheck(expected);held.assertUnchanged();
   const intentFile=path.join(capsule,'closed-failure-retirement.json');files.exclusive(intentFile,json(result));const intent=files.read(intentFile);
   const journal=path.join(capsule,'closed-failure-retirement.jsonl'),fd=fs.openSync(journal,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);
   try{for(let i=0;i<expected.length;i++){
    recheck(expected.slice(i));files.unchanged(intentFile,intent);
    const row=outputFiles[i],p=path.join(r.output,row.name);need(sameOutputIdentity(identity(stat(p)),row.identity),'Copied file changed');
    fs.writeSync(fd,json({name:row.name,event:'unlink-intent',identity:row.identity,sha256:row.sha256}));fs.fsyncSync(fd);
    // Previously removed members cannot be re-admitted through holdAssets.
    need(sameOutputIdentity(identity(stat(p)),row.identity),'Copied file replaced');fs.unlinkSync(p);files.syncDirectory(r.output);
    fs.writeSync(fd,json({name:row.name,event:'unlinked'}));fs.fsyncSync(fd);
   }}finally{fs.closeSync(fd);}
   recheck([]);fs.rmdirSync(r.output);files.syncDirectory(r.workspace);
   const completed={kind:'aglit-package-publication-stage-complete-v1',id,terminalFailure:true,deletedNames:expected,logicalBytesUnlinked:assets.reduce((n,a)=>n+a.size,0),uniqueReclaimedBytes:null,originalOperationSha256:original.sha256,retirementIntentSha256:intent.sha256,nativeStageReferenceClosureVerified:true,ownedNativeCommandGroupsClosed:true,nativeDescendantClosureVerified:false,completedAt:new Date().toISOString()};
   const bytes=json(completed);files.exclusive(path.join(capsule,'completion.json'),bytes);files.replace(file,json({...r,state:'cleaned',completionSha256:files.hash(bytes)}),original);return {...result,disposition:'removed'};
  }finally{if(locked){files.unchanged(ownerFile,owner);need(fs.readdirSync(lock).join(',')==='owner.json','Changed admission lock');fs.unlinkSync(ownerFile);fs.rmdirSync(lock);files.syncDirectory(root);locked=false;}}
 }finally{held.close();}
}
module.exports={retire};
if(require.main===module){
 const [id,mode,...rest]=process.argv.slice(2);need(['--inspect','--apply','--inspect-orphaned','--apply-orphaned'].includes(mode),'Exact stage and inspect/apply required');let options;
 if(rest.length){
  need(process.platform==='win32'&&rest.length===10,'Exact Windows retirement bindings required');const values={};
  for(let n=0;n<rest.length;n+=2){need(['--operation-sha256','--config','--config-sha256','--owner-sid','--hardware-uuid'].includes(rest[n])&&!Object.hasOwn(values,rest[n]),'Unknown or duplicate retirement input');values[rest[n]]=rest[n+1];}
  options={operationSha256:values['--operation-sha256'],configPath:values['--config'],configSha256:values['--config-sha256'],expectedHost:{sid:values['--owner-sid'],hardwareUuid:values['--hardware-uuid']}};
 }
 const result=mode.endsWith('-orphaned')
  ? (need(process.platform==='win32'&&options,'Exact Windows orphaned-copy bindings required'),require('./retire-closed-windows-package-publication.cjs').retireOrphanedCopy({stageId:id,apply:mode==='--apply-orphaned',...options}))
  : retire(id,mode==='--apply',options);
 result.then(v=>console.log(JSON.stringify(v))).catch(e=>{console.error(e.message);process.exitCode=1;});
}
