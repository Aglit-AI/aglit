'use strict';
// Read-only observation by default. The separate explicit record action appends
// count-only retention evidence; neither route retires assets or releases bytes.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawnSync}=require('node:child_process');
const files=require('./package-receipt-files.cjs');
const {assetNames,fields,parseReceipt,updater}=require('./github-package-contract.cjs');
const publicationSchema=require('./package-native-publication.schema.json');
const bindingSchema=require('./package-publication-windows-retirement.schema.json');
const schema=require('./inspect-closed-windows-package-publication.schema.json');
const retention=require('./windows-inactive-publication-retention.cjs');
const ROOT=path.resolve(__dirname,'../..'),HEX=/^[a-f0-9]{64}$/,COMMIT=/^[a-f0-9]{40}$/,UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const OWN=['retire-closed-package-publication.cjs','inspect-closed-windows-package-publication.cjs','inspect-closed-windows-package-publication.ps1','inspect-closed-windows-package-publication.schema.json','README-closed-windows-publication-plan.md','package-publication-windows-retirement.ps1','package-receipt-files.cjs','github-package-contract.cjs','github-package-release.schema.json','customer-installer-manifest.schema.json','customer-installer-windows-manifest.schema.json','package-publication-windows-retirement.schema.json','pipeline-windows-private.cjs','customer-controller-windows-custody.cjs','customer-controller-windows-custody.schema.json','windows-inactive-publication-retention.cjs','windows-inactive-publication-retention.schema.json','record-inactive-windows-package-publication.cjs','package-publication-stage.cjs','package-native-publication.schema.json'];
const json=v=>Buffer.from(JSON.stringify(v)+'\n'),same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const need=(v,code='windows-failed-publication-observation-unavailable')=>{if(!v)throw Error(code);};
function closed(v,keys){need(v&&typeof v==='object'&&!Array.isArray(v)&&same(Object.keys(v).sort(),[...keys].sort()));}
function canonical(p){need(typeof p==='string'&&p.length<=4096&&/^[A-Za-z]:\\/.test(p)&&path.resolve(p)===p&&!/[\x00-\x1f\x7f]/.test(p));files.canonical(p);return p;}
function command(program,args,maximum=4*1024**2){const r=spawnSync(program,args,{cwd:ROOT,encoding:'utf8',stdio:['ignore','pipe','pipe'],windowsHide:true,timeout:15000,maxBuffer:maximum,env:{...process.env,GIT_OPTIONAL_LOCKS:'0',GIT_NO_LAZY_FETCH:'1',GIT_NO_REPLACE_OBJECTS:'1',GIT_TERMINAL_PROMPT:'0',GCM_INTERACTIVE:'never'}});need(!r.error&&!r.signal&&r.status===0&&!r.stderr&&typeof r.stdout==='string');return r.stdout;}
function git(root,args){return command('git',['-c','core.fsmonitor=false','-C',root,...args]);}
function admitRecord(r,id){
 const sealed=retention.sealedFailedOwner(r);
 closed(r,['kind','version','id','packageName','platform','releaseVersion','requestedSource','sourceRoot','sourceRevision','sourceIdentity','tooling','device','owner','originalDirectory','originalAssets','workspace','output','reservedBytes','state','createdAt','nativeChildren','nativeDescendantClosureVerified','workspaceIdentity','outputIdentity','windowsRetirement',...(sealed?['assets','outputFiles']:[])]);
 need(r.kind==='aglit-package-publication-stage-v1'&&r.version===1&&r.id===id&&UUID.test(id)&&r.platform==='win'&&['desktop-app','host-app'].includes(r.packageName)&&r.state==='attention'&&COMMIT.test(r.requestedSource)&&r.sourceRevision===r.requestedSource);
 need(r.device===null&&r.nativeDescendantClosureVerified===false&&Array.isArray(r.nativeChildren)&&(sealed||r.nativeChildren.length===0)&&Number.isFinite(Date.parse(r.createdAt)));
 closed(r.owner,['pid','parentPid','uid','birth']);need(Number.isSafeInteger(r.owner.pid)&&r.owner.pid>1&&Number.isSafeInteger(r.owner.parentPid)&&r.owner.parentPid>1&&r.owner.uid===null&&r.owner.birth===null);
 canonical(r.sourceRoot);canonical(r.originalDirectory);canonical(r.workspace);canonical(r.output);
 need(r.workspace===path.join(r.sourceRoot,'release','github-stage-'+id)&&r.output===path.join(r.workspace,'artifacts'));
 need(path.dirname(path.dirname(r.originalDirectory))===path.join(r.sourceRoot,'release')&&/^github-build-[a-f0-9-]{36}$/.test(path.basename(path.dirname(r.originalDirectory)))&&path.basename(r.originalDirectory)==='artifacts');
 const names=assetNames(r.releaseVersion,'win',r.packageName);
 need(Array.isArray(r.originalAssets)&&r.originalAssets.length===3&&same(r.originalAssets.map(v=>v.name),names));
 for(const row of r.originalAssets){closed(row,['name','size','sha256']);need(Number.isSafeInteger(row.size)&&row.size>0&&row.size<=2147483648&&HEX.test(row.sha256));}
 need(r.reservedBytes===r.originalAssets.reduce((n,v)=>n+v.size,0)+65536);
 need(fields(r.windowsRetirement,bindingSchema)&&r.windowsRetirement.stageId===id&&r.windowsRetirement.sourceRevision===r.sourceRevision&&r.windowsRetirement.profile.ownerPid===r.owner.pid);
 need(r.tooling&&typeof r.tooling==='object'&&!Array.isArray(r.tooling)&&Object.keys(r.tooling).length>=4&&Object.keys(r.tooling).length<=32);
 for(const [leaf,sha]of Object.entries(r.tooling))need(path.basename(leaf)===leaf&&/^[A-Za-z0-9.-]+$/.test(leaf)&&HEX.test(sha));
 return names;
}
function remote(packageName,version){
 return ['stable','canary'].map(channel=>{
  const repository='Aglit-AI/'+packageName+'-release'+(channel==='canary'?'-canary':''),endpoint='repos/'+repository+'/releases/tags/v'+version;
  const r=spawnSync('gh',['api','--method','GET','--include',endpoint],{encoding:'utf8',stdio:['ignore','pipe','pipe'],windowsHide:true,timeout:15000,maxBuffer:1024**2});
  const match=typeof r.stdout==='string'&&/^HTTP\/[\d.]+ (\d{3})[^\r\n]*\r?\n/.exec(r.stdout),status=match?Number(match[1]):null;
  if(r.error||r.signal||status!==200)return{channel,repository,endpoint,status,observation:status===404?'not-found':'unavailable'};
  need(r.status===0&&!r.stderr);const split=/\r?\n\r?\n/.exec(r.stdout);need(split);const v=JSON.parse(r.stdout.slice(split.index+split[0].length));
  need(Number.isSafeInteger(v.id)&&v.tag_name==='v'+version&&typeof v.draft==='boolean'&&typeof v.prerelease==='boolean'&&typeof v.target_commitish==='string'&&Array.isArray(v.assets)&&v.assets.length<=16);
  const assets=v.assets.map(a=>{need(Number.isSafeInteger(a.id)&&typeof a.name==='string'&&a.name.length<=200&&Number.isSafeInteger(a.size)&&a.size>=0&&typeof a.state==='string'&&a.state.length<=32&&(a.digest===null||typeof a.digest==='string'&&/^sha256:[a-f0-9]{64}$/.test(a.digest)));return{id:a.id,name:a.name,size:a.size,digest:a.digest,state:a.state};});
  return{channel,repository,endpoint,status,observation:assets.length?'assets-present':'empty-at-observation',releaseId:v.id,draft:v.draft,prerelease:v.prerelease,target:v.target_commitish,assets};
 });
}
async function observe(id,record,expectedOperationSha256){
 need(process.platform==='win32'&&process.arch==='x64'&&UUID.test(id));
 if(record)need(typeof expectedOperationSha256==='string'&&HEX.test(expectedOperationSha256),'windows-inactive-publication-exact-operation-required');
 const revision=git(ROOT,['rev-parse','HEAD']).trim();need(COMMIT.test(revision)&&!git(ROOT,['status','--porcelain','--untracked-files=normal']).trim(),'windows-failed-publication-inspection-source-changed');
 const held=[],proofs=[];const stamp=s=>[s.dev,s.ino,s.size,s.mode,s.nlink,s.birthtimeNs,s.mtimeNs,s.ctimeNs].map(String).join(':');
 function source(file,expected,tooling=true){canonical(file);const before=fs.lstatSync(file,{bigint:true});need(before.isFile()&&!before.isSymbolicLink()&&before.nlink===1n&&before.size>0n&&before.size<=2097152n);const fd=fs.openSync(file,fs.constants.O_RDONLY);held.push({fd,file,stamp:stamp(before)});const bytes=fs.readFileSync(fd);need(bytes.length===Number(before.size)&&(!expected||files.hash(bytes)===expected));if(tooling)proofs.push({path:file,sha256:files.hash(bytes)});return bytes;}
 function unchanged(){for(const q of held)need(stamp(fs.fstatSync(q.fd,{bigint:true}))===q.stamp&&stamp(fs.lstatSync(q.file,{bigint:true}))===q.stamp);}
 try{
  const programs={};for(const leaf of OWN){const bytes=source(path.join(__dirname,leaf));need(bytes.equals(Buffer.from(git(ROOT,['show',revision+':scripts/deploy/'+leaf]))));programs[leaf]=bytes;}
  const operation=path.join(os.homedir(),'.aglit-ai','release-artifacts','.package-publication-staging',id,'operation.json'),original=files.read(operation);need(original);
  if(record)need(original.sha256===expectedOperationSha256,'windows-inactive-publication-operation-changed');
  const r=JSON.parse(original.bytes);need(json(r).equals(original.bytes));const names=admitRecord(r,id);
  const sealed=retention.sealedFailedOwner(r);
  if(record)need(retention.preseal(r)||sealed,'windows-inactive-publication-source-policy-unavailable');
  let sealedInputSha256=null;
  if(sealed){
   const inputFile=path.join(r.workspace,'publication-input.json'),saved=files.read(inputFile);need(saved);source(inputFile,saved.sha256,false);
   const input=JSON.parse(saved.bytes);need(json(input).equals(saved.bytes));closed(input,publicationSchema.required);
   for(const[key,value]of Object.entries(input))if(key!=='receipt')need(fields(value,publicationSchema.properties[key]));
   const receipt=parseReceipt(input.receipt);
   need(input.operationId===id&&input.package===r.packageName&&input.platform==='win'&&input.source===r.requestedSource&&input.version===r.releaseVersion&&input.sourceRoot===r.sourceRoot&&input.directory===r.output&&input.stageEvidence===operation&&input.receiptSha256===files.hash(json(receipt))&&receipt.package===r.packageName&&receipt.platform==='win'&&receipt.sourceCommit===r.requestedSource&&receipt.version===r.releaseVersion&&receipt.windowsSigningPolicy==='unsigned-user-accepted'&&same(receipt.assets.map(({name,size,sha256})=>({name,size,sha256})),r.originalAssets));
   for(const[name,bytes]of [['latest.yml',Buffer.from(updater(receipt))],['github-release-win.json',json(receipt)]]){
    const row=r.assets.find(a=>a.name===name),file=path.join(r.output,name),savedMetadata=files.read(file);need(row&&savedMetadata&&savedMetadata.bytes.equals(bytes)&&row.size===bytes.length&&row.sha256===files.hash(bytes));source(file,savedMetadata.sha256,false);
   }
   for(const row of r.outputFiles){const s=fs.lstatSync(path.join(r.output,row.name),{bigint:true});need(same([s.dev,s.ino,s.mode,s.uid,s.gid,s.nlink,s.size,s.birthtimeNs,s.mtimeNs,s.ctimeNs].map(String),row.identity));}
   sealedInputSha256=saved.sha256;
  }
  const retentionFile=path.join(path.dirname(operation),retention.LEAF);
  if(record)need(!fs.existsSync(retentionFile),'windows-inactive-publication-existing-proof-preserved');
  const sourceHeadBefore=git(r.sourceRoot,['rev-parse','HEAD']).trim();need(COMMIT.test(sourceHeadBefore));
  // The producer may have legitimately selected a newer build. Read its old
  // immutable Git blobs from our object store, never overlay its current files.
  for(const [leaf,sha]of Object.entries(r.tooling))need(files.hash(Buffer.from(git(ROOT,['show',r.sourceRevision+':scripts/deploy/'+leaf])))===sha);
  const parent=programs['package-publication-windows-retirement.ps1'].toString('utf8'),start=parent.indexOf('using System;'),end=parent.indexOf("\n'@",start);need(start>=0&&end>start&&parent.indexOf('using System;',start+1)===-1);
  // A read-only directory hold needs FILE_LIST_DIRECTORY as well as metadata.
  const typeSource=parent.slice(start,end);need(typeSource.split('(directory?0x20080u:').length===2);
  const nativeType=typeSource.replace('(directory?0x20080u:','(directory?0x20081u:');
  const beforeRemote=record?null:remote(r.packageName,r.releaseVersion);unchanged();files.unchanged(operation,original);
  let privateType=record?require('./customer-controller-windows-custody.cjs').windowsPrivateOutputTypeSource():null;
  if(record){const creation='ref attributes,1,0x2200000,IntPtr.Zero)';need(privateType.split(creation).length===2);privateType=privateType.replace(creation,'ref attributes,1,0x82200000,IntPtr.Zero)');}
  const request={mode:record?'retain-inactive':'inspect',stageId:id,operation,operationSha256:original.sha256,nativeBindingSha256:files.hash(json(r.windowsRetirement)),inspectionSource:revision,toolingSha256:files.hash(json(proofs.map(v=>({name:path.basename(v.path),sha256:v.sha256})))),toolingRoot:ROOT,sourceFiles:proofs,typeSource:Buffer.from(nativeType).toString('base64'),custodyTypeSource:privateType?Buffer.from(privateType).toString('base64'):null,requesterPid:process.pid,node:process.execPath,sealedInputSha256};
  const bootstrap=String.raw`$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue';$v=[Console]::In.ReadToEnd()|ConvertFrom-Json;if($v.code-isnot[string]-or$v.request-isnot[string]){exit 1};$bytes=[Convert]::FromBase64String($v.code);if($bytes.Length-gt32768){exit 1};[Console]::SetIn([IO.StringReader]::new($v.request));& ([ScriptBlock]::Create([Text.UTF8Encoding]::new($false,$true).GetString($bytes)))`;
  const env={SystemRoot:'C:\\Windows',WINDIR:'C:\\Windows',PATH:'C:\\Windows\\System32',PSModulePath:'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules'};
  for(const key of ['TEMP','TMP'])if(process.env[key])env[key]=canonical(process.env[key]);
  const child=spawnSync('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(bootstrap,'utf16le').toString('base64')],{cwd:ROOT,env,encoding:'utf8',windowsHide:true,input:JSON.stringify({code:programs['inspect-closed-windows-package-publication.ps1'].toString('base64'),request:JSON.stringify(request)}),stdio:['pipe','pipe','pipe'],timeout:300000,maxBuffer:65536});
  if(child.error||child.signal||child.status!==0||child.stderr){const phase=typeof child.stderr==='string'&&/^windows-failed-publication-native-observation-unavailable;phase=(request|compilation|parent|operation|identity|source-custody|owner-and-names|census|asset-custody|final-recheck|retention)\r?\n$/.exec(child.stderr);throw Error(phase?'windows-failed-publication-native-'+phase[1]+'-unavailable':'windows-failed-publication-native-observation-unavailable');}
  const native=JSON.parse(child.stdout);need(fields(native,schema)&&native.nativePid===child.pid&&native.stageId===id&&native.operationSha256===original.sha256&&same(native.copiedAssets.map(({name,size,sha256})=>({name,size,sha256})),r.originalAssets));
  need(sealed?native.sealed?.publicationInputSha256===sealedInputSha256&&same(native.sealed.metadata.map(({name,size,sha256})=>({name,size,sha256})),r.assets.slice(3)):native.sealed===undefined);
  unchanged();files.unchanged(operation,original);const afterRemote=record?null:remote(r.packageName,r.releaseVersion);unchanged();files.unchanged(operation,original);
  const sourceHeadAfter=git(r.sourceRoot,['rev-parse','HEAD']).trim();need(COMMIT.test(sourceHeadAfter));
  need(git(ROOT,['rev-parse','HEAD']).trim()===revision&&!git(ROOT,['status','--porcelain','--untracked-files=normal']).trim(),'windows-failed-publication-inspection-source-changed');unchanged();
  if(record){const saved=files.read(retentionFile);need(saved&&native.retention?.file===retentionFile&&native.retention.sha256===saved.sha256&&retention.qualified(saved.bytes,original.bytes,id),'windows-inactive-publication-record-unavailable');return{kind:'aglit-windows-inactive-publication-recorded-v1',stageId:id,file:retentionFile,sha256:saved.sha256,inspectionSource:revision,originalOperationSha256:original.sha256,reservedBytes:r.reservedBytes,operationUnchanged:true,allBytesRetained:true,countOnly:true,cleanupAuthority:false,publicationAuthority:false,native};}
  const remoteStable=same(beforeRemote,afterRemote);
  return{kind:'aglit-windows-failed-publication-plan-v1',stageId:id,observedAt:new Date().toISOString(),inspectionSource:revision,originalSource:r.sourceRevision,currentProducerSource:{before:sourceHeadBefore,after:sourceHeadAfter},originalOperationSha256:original.sha256,state:r.state,reservedBytes:r.reservedBytes,copiedBytes:r.originalAssets.reduce((n,v)=>n+v.size,0),originalOwner:{pid:r.windowsRetirement.profile.ownerPid,birth:r.windowsRetirement.profile.ownerBirth,sid:native.sid,hardwareUuid:native.hardwareUuid},native,remote:{stableAcrossObservation:remoteStable,releases:afterRemote},gates:{originalNativeBindingAndSourceBlobsVerified:true,originalProducerSourceStillSelected:sourceHeadBefore===r.sourceRevision&&sourceHeadAfter===r.sourceRevision,originalOwnerOccurrenceClosed:true,originalAndCopiedFullHashesVerified:true,originalCopyCreationIdentityAvailable:false,instrumentedChildrenRecorded:r.nativeChildren.length,historicalDescendantClosureVerified:false,allCurrentReferencesExcluded:false,publicationAuthoritySidecarsObservedAbsent:true,remoteOutcomeReconciled:false,terminalCommandReceiptAvailable:false},eventualScope:{copies:r.originalAssets.map(v=>path.join(r.output,v.name)),emptyOutputDirectory:r.output,retain:[r.originalDirectory,r.workspace,path.dirname(operation),operation],logicalCopiedBytes:r.originalAssets.reduce((n,v)=>n+v.size,0)},disposition:'preserved-readonly-plan',applySupported:false,reservationChanged:false,publicationClaimed:false};
 }finally{for(const q of held)fs.closeSync(q.fd);}
}
const inspect=id=>observe(id,false,null),recordInactive=(id,sha256)=>observe(id,true,sha256);
module.exports={inspect,recordInactive,admitRecord};
