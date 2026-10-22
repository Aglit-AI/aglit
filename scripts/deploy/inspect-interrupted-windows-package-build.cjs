'use strict';
// Read-only first: this does not restore an interrupted command's closure marker.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {DatabaseSync}=require('node:sqlite');
const files=require('./package-receipt-files.cjs');
const schema=require('./inspect-interrupted-windows-package-build.schema.json');
const {parsePipelineExecution}=require('../../packages/pipeline-app/src/package-cd-report.cjs');
const ROOT=path.resolve(__dirname,'../..');
const OWN=['scripts/deploy/inspect-interrupted-windows-package-build.cjs','scripts/deploy/inspect-interrupted-windows-package-build.ps1','scripts/deploy/inspect-interrupted-windows-package-build.schema.json','scripts/deploy/package-publication-windows-retirement.ps1','scripts/deploy/package-receipt-files.cjs','scripts/deploy/pipeline-windows-private.cjs','scripts/deploy/customer-controller-windows-custody.cjs','scripts/deploy/customer-controller-windows-custody.schema.json','packages/pipeline-app/src/package-cd-report.cjs'];
const need=(v,code='interrupted-windows-build-inspection-unavailable')=>{if(!v)throw Error(code);};
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const json=v=>Buffer.from(JSON.stringify(v)+'\n');
const stamp=s=>[s.dev,s.ino,s.size,s.nlink,s.mtimeNs,s.ctimeNs].map(String).join(':');
function heldFile(file,expected){
 const named=fs.lstatSync(file,{bigint:true});need(named.isFile()&&!named.isSymbolicLink()&&named.nlink===1n&&named.size>0n&&named.size<=2097152n,'interrupted-windows-build-source-unavailable');const fd=fs.openSync(file,'r');let closed=false;
 try{const opened=fs.fstatSync(fd,{bigint:true});need(['dev','ino','size','nlink'].every(k=>opened[k]===named[k]),'interrupted-windows-build-input-changed');const pathStamp=stamp(named),fdStamp=stamp(opened);
  const unchanged=()=>{need(!closed&&stamp(fs.fstatSync(fd,{bigint:true}))===fdStamp&&stamp(fs.lstatSync(file,{bigint:true}))===pathStamp,'interrupted-windows-build-input-changed');};
  const bounded=Buffer.alloc(Number(named.size)+1);let size=0;while(size<bounded.length){const n=fs.readSync(fd,bounded,size,bounded.length-size,size);if(!n)break;size+=n;}need(size===Number(named.size),'interrupted-windows-build-input-changed');const bytes=bounded.subarray(0,size);need(!expected||hash(bytes)===expected,'interrupted-windows-build-input-changed');unchanged();
  return {bytes,unchanged,close(){if(!closed){closed=true;fs.closeSync(fd);}}};
 }catch(e){fs.closeSync(fd);throw e;}
}
function shape(v,rule){
 need(v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')===rule.required.slice().sort().join(','),'interrupted-windows-build-input-invalid');
 for(const[k,r]of Object.entries(rule.properties)){
  const x=v[k];need((!Object.hasOwn(r,'const')||x===r.const)&&(!r.enum||r.enum.includes(x))&&(!r.type||(r.type==='integer'?Number.isSafeInteger(x):typeof x===r.type))&&(!r.pattern||typeof x==='string'&&new RegExp(r.pattern).test(x))&&(r.minimum===undefined||x>=r.minimum)&&(r.maximum===undefined||x<=r.maximum),'interrupted-windows-build-input-invalid');
 }
 return v;
}
function canonicalJson(bytes){need(Buffer.isBuffer(bytes)&&bytes.length>0&&bytes.length<=65536,'interrupted-windows-build-input-invalid');let v;try{v=JSON.parse(bytes.toString('utf8'));}catch{need(false,'interrupted-windows-build-input-invalid');}need(json(v).equals(bytes),'interrupted-windows-build-input-invalid');return v;}
function git(directory,args,maximum=1048576){const r=spawnSync('git',['--no-replace-objects','--no-optional-locks','-c','core.fsmonitor=false','-C',directory,...args],{encoding:null,windowsHide:true,stdio:['ignore','pipe','pipe'],timeout:15000,maxBuffer:maximum,env:{...process.env,GIT_NO_LAZY_FETCH:'1',GIT_NO_REPLACE_OBJECTS:'1',GIT_TERMINAL_PROMPT:'0',GCM_INTERACTIVE:'never'}});need(!r.error&&!r.signal&&r.status===0&&!r.stderr.length,'interrupted-windows-build-source-unavailable');return r.stdout;}
function inputs(request,config,state,operation,receipt){
 shape(request,schema.$defs.request);
 need(config.branch==='master'&&config.report?.runner==='eglit'&&config.stateDirectory===path.join(path.dirname(request.configPath),'state')&&Array.isArray(config.targets),'interrupted-windows-build-config-changed');
 const targets=config.targets.filter(v=>v.id===request.targetId);need(targets.length===1,'interrupted-windows-build-config-changed');const target=targets[0];
 need(target.package==='packages/desktop-app'&&target.platform==='win32'&&target.directory===request.sourceRoot,'interrupted-windows-build-config-changed');
 need(state.id===target.id&&state.package===target.package&&state.sha===request.sourceCommit&&state.phase==='attention'&&state.stage==='build'&&state.failureCommandClosed===false&&(!Object.hasOwn(state,'failedAt')||state.failedAt===null)&&Array.isArray(state.completedStages)&&state.completedStages.length===0,'interrupted-windows-build-state-changed');
 const execution=parsePipelineExecution(state.execution),run=execution.run,attempt=execution.attempts.at(-1);
 need(run.id===request.runId&&run.pipelineId==='eglit:'+request.targetId&&run.sourceCommit===request.sourceCommit&&run.status==='running'&&run.completedAt===null&&attempt?.id===request.attemptId&&attempt.runId===run.id&&attempt.stepId==='build'&&attempt.attempt>=1&&attempt.status==='blocked'&&attempt.exitCode===request.exitCode&&attempt.signal===null&&attempt.logRef===attempt.id&&attempt.completedAt===request.completedAt,'interrupted-windows-build-attempt-changed');
 need(operation.kind==='aglit-native-package-build-operation-v1'&&operation.version===1&&operation.id===request.operationId&&operation.action==='build'&&operation.packageName==='desktop-app'&&operation.platform==='win'&&operation.sourceRoot===request.sourceRoot&&operation.source===request.sourceCommit&&/^\d+\.\d+\.\d+$/.test(operation.marketingVersion)&&operation.state==='building'&&Number.isSafeInteger(operation.owner?.pid)&&operation.owner.pid>1&&Number.isSafeInteger(operation.owner.parentPid)&&operation.owner.parentPid>1&&operation.owner.platform==='win32'&&operation.stateFile===path.join(request.sourceRoot,'.deploy-state','desktop-app-package.json')&&operation.previousReceiptSha256===request.receiptSha256,'interrupted-windows-build-operation-changed');
 const workspace=path.join(request.sourceRoot,'release','github-build-'+operation.id);
 need(operation.plannedOutputs?.workspace===workspace&&operation.plannedOutputs.outputDirectory===path.join(workspace,'artifacts')&&/^[a-f0-9]{40}$/.test(receipt.source)&&/^\d+\.\d+\.\d+$/.test(receipt.version)&&receipt.platform==='win'&&receipt.continuous===true&&['signed','unsigned-user-accepted','unsigned-build-only'].includes(receipt.windowsSigningPolicy)&&request.nextSource!==request.sourceCommit,'interrupted-windows-build-receipt-changed');
 return {target,workspace};
}
async function inspect(requestFile,expectedRequestSha256){
 need(process.platform==='win32'&&process.arch==='x64'&&/^[a-f0-9]{64}$/.test(expectedRequestSha256||''),'interrupted-windows-build-platform-required');
 const originalRequest=files.read(requestFile);need(originalRequest&&originalRequest.sha256===expectedRequestSha256,'interrupted-windows-build-request-changed');const request=shape(canonicalJson(originalRequest.bytes),schema.$defs.request);
 need(request.configPath.startsWith(path.join(os.homedir(),'.aglit-ai')+path.sep),'interrupted-windows-build-original-profile-required');
 const revision=git(ROOT,['rev-parse','HEAD']).toString().trim();need(/^[a-f0-9]{40}$/.test(revision)&&!git(ROOT,['status','--porcelain','--untracked-files=normal']).length,'interrupted-windows-build-source-unavailable');
 const held=[];let lease;
 function hold(file,expected){const h=heldFile(file,expected);held.push(h);return h.bytes;}
 function unchanged(){for(const q of held)q.unchanged();}
 try{
  const programs={},sourceFiles=[];for(const relative of OWN){const bytes=hold(path.join(ROOT,relative));need(bytes.equals(git(ROOT,['show',revision+':'+relative])),'interrupted-windows-build-source-unavailable');programs[relative]=bytes;sourceFiles.push({path:path.join(ROOT,relative),sha256:hash(bytes)});}
  const stateRoot=path.join(path.dirname(request.configPath),'state'),stateFile=path.join(stateRoot,request.targetId+'.json'),operationFile=path.join(os.homedir(),'.aglit-ai','release-artifacts','.package-operations-desktop-app',request.operationId,'operation.json'),receiptFile=path.join(request.sourceRoot,'.deploy-state','desktop-app-package.json');
  const inputFiles=[{path:requestFile,sha256:expectedRequestSha256},{path:request.configPath,sha256:request.configSha256},{path:stateFile,sha256:request.stateSha256},{path:operationFile,sha256:request.operationSha256},{path:receiptFile,sha256:request.receiptSha256}];
  const bytes=inputFiles.map(v=>hold(v.path,v.sha256)),[config,state,operation,receipt]=bytes.slice(1).map(b=>JSON.parse(b.toString('utf8'))),bound=inputs(request,config,state,operation,receipt);
  need(git(request.sourceRoot,['rev-parse','HEAD']).toString().trim()===request.sourceCommit&&!git(request.sourceRoot,['status','--porcelain','--untracked-files=normal']).length,'interrupted-windows-build-original-source-changed');
  const lockFile=path.join(stateRoot,'runner-lock.sqlite');files.directory(stateRoot,true);const beforeLock=fs.lstatSync(lockFile,{bigint:true});need(beforeLock.isFile()&&!beforeLock.isSymbolicLink()&&beforeLock.nlink===1n&&beforeLock.size<=65536n,'interrupted-windows-build-queue-changed');lease=new DatabaseSync(lockFile,{open:true});lease.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE');
  const currentLock=fs.lstatSync(lockFile,{bigint:true});need(['dev','ino','nlink','birthtimeNs'].every(k=>currentLock[k]===beforeLock[k]),'interrupted-windows-build-queue-changed');
  const parent=programs['scripts/deploy/package-publication-windows-retirement.ps1'].toString('utf8'),start=parent.indexOf('using System;'),end=parent.indexOf("\n'@",start);need(start>=0&&end>start,'interrupted-windows-build-source-unavailable');
  const typeSource=parent.slice(start,end);need(typeSource.split('(directory?0x20080u:').length===2,'interrupted-windows-build-source-unavailable');
  const nativeRequest={request,requestFile,requestSha256:expectedRequestSha256,sourceRoot:ROOT,sourceRevision:revision,sourceFiles,inputFiles,workspace:bound.workspace,typeSource:Buffer.from(typeSource.replace('(directory?0x20080u:','(directory?0x20081u:')).toString('base64'),requesterPid:process.pid,node:process.execPath};
  const bootstrap=String.raw`$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue';$v=[Console]::In.ReadToEnd()|ConvertFrom-Json;if(($v.PSObject.Properties.Name|Sort-Object)-join','-cne'code,request'){exit 1};$b=[Convert]::FromBase64String($v.code);if($b.Length-lt1-or$b.Length-gt65536){exit 1};[Console]::SetIn([IO.StringReader]::new($v.request));. ([ScriptBlock]::Create([Text.UTF8Encoding]::new($false,$true).GetString($b)))`;
  const env={SystemRoot:'C:\\Windows',WINDIR:'C:\\Windows',PATH:'C:\\Windows\\System32',PSModulePath:'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules'};for(const k of ['TEMP','TMP'])if(process.env[k])env[k]=process.env[k];
  unchanged();const child=spawnSync('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(bootstrap,'utf16le').toString('base64')],{cwd:ROOT,env,encoding:'utf8',windowsHide:true,input:JSON.stringify({code:programs['scripts/deploy/inspect-interrupted-windows-package-build.ps1'].toString('base64'),request:JSON.stringify(nativeRequest)}),stdio:['pipe','pipe','pipe'],timeout:180000,maxBuffer:65536});
  need(!child.error&&!child.signal&&child.status===0&&!child.stderr,'interrupted-windows-build-native-inspection-unavailable');const result=shape(JSON.parse(child.stdout),schema.$defs.nativeResult);need(result.nativePid===child.pid&&result.ready===(result.blocker===null),'interrupted-windows-build-native-inspection-unavailable');
  unchanged();files.unchanged(requestFile,originalRequest);need(git(ROOT,['rev-parse','HEAD']).toString().trim()===revision&&!git(ROOT,['status','--porcelain','--untracked-files=normal']).length,'interrupted-windows-build-source-unavailable');need(git(request.sourceRoot,['rev-parse','HEAD']).toString().trim()===request.sourceCommit&&!git(request.sourceRoot,['status','--porcelain','--untracked-files=normal']).length,'interrupted-windows-build-original-source-changed');
  return {kind:'aglit-interrupted-windows-package-build-readonly-plan-v1',inspectionSource:revision,requestSha256:expectedRequestSha256,stateSha256:request.stateSha256,runId:request.runId,attemptId:request.attemptId,sourceCommit:request.sourceCommit,nextSource:request.nextSource,oldOutcome:'interrupted-unsettled',oldFailureCommandClosed:false,historicalDescendantClosureVerified:false,stateUnchanged:true,applySupported:false,publicationAuthority:false,native:result};
 }finally{try{lease?.close();}finally{for(const q of held)q.close();}}
}
async function main(args){need(args.length===4&&args[0]==='--inspect'&&args[2]==='--request-sha256'&&path.isAbsolute(args[1]),'Usage: inspect-interrupted-windows-package-build.cjs --inspect <private-request> --request-sha256 <sha256>');return inspect(args[1],args[3]);}
if(require.main===module)main(process.argv.slice(2)).then(v=>process.stdout.write(JSON.stringify(v)+'\n')).catch(e=>{const code=/^interrupted-windows-build-[a-z-]+$/.test(e.message)?e.message:'interrupted-windows-build-inspection-unavailable';process.stderr.write(code+'\n');process.exitCode=1;});
module.exports={inspect,shape,canonicalJson,inputs,heldFile};
