'use strict';
// Retire only disposable staging copies. No publication, source or build deletion.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawnSync}=require('node:child_process');
const files=require('./package-receipt-files.cjs');
const {fields,assetNames,releaseAssetNames}=require('./github-package-contract.cjs');
const schema=require('./retire-closed-windows-package-publication.schema.json');
const bindingSchema=require('./package-publication-windows-retirement.schema.json');
const ROOT=path.resolve(__dirname,'../..'),HEX=/^[a-f0-9]{64}$/,COMMIT=/^[a-f0-9]{40}$/;
const OWN=['retire-closed-package-publication.cjs','retire-closed-windows-package-publication.cjs','retire-closed-windows-package-publication.ps1','retire-closed-windows-package-publication.schema.json','package-publication-windows-retirement.cjs','package-publication-windows-retirement.ps1','README-package-publication-windows-retirement.md','package-receipt-files.cjs','github-package-contract.cjs','github-package-release.schema.json','customer-installer-manifest.schema.json','customer-installer-windows-manifest.schema.json','package-publication-windows-retirement.schema.json'];
const json=value=>Buffer.from(JSON.stringify(value)+'\n'),same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const MISSING_STATE='reservation-reconciled',MISSING_POLICY=schema.$defs.reconciliation.properties.policy.const;
const need=(ok,code='windows-closed-copy-retirement-unavailable')=>{if(!ok)throw Error(code);};
function keys(value,required,optional=[]){need(value&&typeof value==='object'&&!Array.isArray(value)&&required.every(k=>Object.hasOwn(value,k))&&Object.keys(value).every(k=>required.includes(k)||optional.includes(k)));}
function canonical(file){files.canonical(file);need(typeof file==='string'&&file.length<=4096&&path.isAbsolute(file)&&path.normalize(file)===file&&!/[\x00-\x1f\x7f]/.test(file));return file;}
function git(args){const r=spawnSync('git',['-C',ROOT,...args],{encoding:'utf8',windowsHide:true,timeout:15000,maxBuffer:2097152,env:{...process.env,GIT_OPTIONAL_LOCKS:'0',GIT_NO_LAZY_FETCH:'1',GIT_NO_REPLACE_OBJECTS:'1',GIT_TERMINAL_PROMPT:'0'}});need(!r.error&&!r.signal&&r.status===0&&!r.stderr);return r.stdout;}
function sources(){
 const head=git(['rev-parse','HEAD']).trim();need(COMMIT.test(head)&&!git(['status','--porcelain=v1','--untracked-files=normal']).trim(),'windows-closed-copy-source-changed');
 const rows=OWN.map(name=>{const file=path.join(__dirname,name),bytes=fs.readFileSync(file);need(bytes.length>0&&bytes.length<=2097152&&bytes.equals(Buffer.from(git(['show',head+':scripts/deploy/'+name]))));return {path:file,sha256:files.hash(bytes)};});
 return {head,rows};
}
function admitRecord(r,id){
 const rule=schema.$defs.operation;keys(r,rule.required,rule.optional);
 need(r.kind==='aglit-package-publication-stage-v1'&&r.version===1&&r.id===id&&r.platform==='win'&&['desktop-app','host-app'].includes(r.packageName)&&rule.states.includes(r.state)&&COMMIT.test(r.requestedSource)&&COMMIT.test(r.sourceRevision)&&r.device===null&&r.nativeDescendantClosureVerified===false&&Number.isFinite(Date.parse(r.createdAt)));
 keys(r.owner,['pid','parentPid','uid','birth']);need(Number.isSafeInteger(r.owner.pid)&&r.owner.pid>1&&Number.isSafeInteger(r.owner.parentPid)&&r.owner.parentPid>1&&r.owner.uid===null&&r.owner.birth===null);
 for(const file of [r.sourceRoot,r.workspace,r.output,r.originalDirectory])canonical(file);
 need(r.workspace===path.join(r.sourceRoot,'release','github-stage-'+id)&&r.output===path.join(r.workspace,'artifacts')&&r.output!==r.originalDirectory);
 // The original producer permits a separate original build and tooling root.
 // This path is read-only; only the exact stage under sourceRoot is disposed.
 need(path.basename(r.originalDirectory)==='artifacts'&&path.basename(path.dirname(path.dirname(r.originalDirectory)))==='release'&&/^github-build-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(path.basename(path.dirname(r.originalDirectory))));
 const identity=v=>Array.isArray(v)&&v.length===6&&v.every(x=>typeof x==='string'&&/^-?[0-9]{1,30}$/.test(x));
 need(identity(r.sourceIdentity));for(const key of ['workspaceIdentity','outputIdentity'])if(Object.hasOwn(r,key))need(identity(r[key]));
 const names=assetNames(r.releaseVersion,'win',r.packageName);
 need(Array.isArray(r.originalAssets)&&r.originalAssets.length===3&&same(r.originalAssets.map(a=>a.name),names)&&r.originalAssets.every(a=>fields(a,schema.$defs.asset))&&r.reservedBytes===r.originalAssets.reduce((n,a)=>n+a.size,65536));
 need(Array.isArray(r.nativeChildren)&&r.nativeChildren.length<=32);for(const c of r.nativeChildren){keys(c,['pid','status','signal','error','isolatedProcessGroup','groupAbsent']);need(Number.isSafeInteger(c.pid)&&c.pid>1&&Number.isSafeInteger(c.status)&&c.status>=0&&c.status<=255&&c.signal===null&&c.error===false&&c.isolatedProcessGroup===false&&c.groupAbsent===false);}
 if(Object.hasOwn(r,'windowsRetirement'))need(fields(r.windowsRetirement,bindingSchema)&&r.windowsRetirement.stageId===id&&r.windowsRetirement.sourceRevision===r.sourceRevision&&r.windowsRetirement.profile.ownerPid===r.owner.pid);
 if(Object.hasOwn(r,'stageBudget')){keys(r.stageBudget,['policySha256','maxPending','maxPendingBytes']);need(HEX.test(r.stageBudget.policySha256)&&[10,12,14].includes(r.stageBudget.maxPending)&&r.stageBudget.maxPendingBytes===24*1024**3);}
 need(r.tooling&&typeof r.tooling==='object'&&!Array.isArray(r.tooling)&&Object.keys(r.tooling).length>=4&&Object.keys(r.tooling).length<=32);
 for(const [leaf,sha]of Object.entries(r.tooling))need(/^[A-Za-z0-9.-]+$/.test(leaf)&&path.basename(leaf)===leaf&&HEX.test(sha));
 if(Object.hasOwn(r,'assets')){
  need(Array.isArray(r.assets)&&r.assets.length===5&&same(r.assets.map(a=>a.name),releaseAssetNames(r.releaseVersion,'win',r.packageName))&&r.assets.every(a=>fields(a,schema.$defs.asset))&&same(r.assets.slice(0,3),r.originalAssets)&&r.assets.slice(3).every(a=>a.size<=65536));
  need(Array.isArray(r.outputFiles)&&r.outputFiles.length===5&&same(r.outputFiles.map(({name,size,sha256})=>({name,size,sha256})),r.assets));
  for(const row of r.outputFiles){keys(row,['name','size','sha256','identity']);need(Array.isArray(row.identity)&&row.identity.length===10&&row.identity.every(x=>typeof x==='string'&&/^-?[0-9]{1,30}$/.test(x)));}
 }else need(!Object.hasOwn(r,'outputFiles'));
 // A verified publisher can finish and then defer copy cleanup. Its saved
 // publication metadata is retained evidence, never retirement authority.
 if(Object.hasOwn(r,'publication')||Object.hasOwn(r,'publishedAt')){
  need(r.state==='cleanup-deferred'&&Object.hasOwn(r,'assets')&&fields(r.publication,schema.$defs.publication));
  const p=r.publication;
  need(p.package===r.packageName&&p.platform===r.platform&&p.version===r.releaseVersion&&p.sourceCommit===r.requestedSource);
  need([`Aglit-AI/${r.packageName}-release`,`Aglit-AI/${r.packageName}-release-canary`].includes(p.repository)&&p.url===`https://github.com/${p.repository}/releases/tag/v${r.releaseVersion}`);
  need(typeof r.publishedAt==='string'&&new RegExp(schema.$defs.publishedAt.pattern).test(r.publishedAt)&&Number.isFinite(Date.parse(r.publishedAt))&&new Date(r.publishedAt).toISOString()===r.publishedAt&&Date.parse(r.publishedAt)>=Date.parse(r.createdAt));
 }
 if(Object.hasOwn(r,'cleanupReason'))need(typeof r.cleanupReason==='string'&&/^[a-z-]{1,80}$/.test(r.cleanupReason));
 return r.assets??r.originalAssets;
}
function mutex(root){
 files.directory(root,true);const lock=path.join(root,'.admission-lock');files.exclusiveDirectory(lock);
 const file=path.join(lock,'owner.json');files.exclusive(file,json({kind:'aglit-publication-admission-v1',pid:process.pid}));const original=files.read(file),s=fs.lstatSync(lock,{bigint:true}),identity=[s.dev,s.ino,s.birthtimeNs].map(String);
 return ()=>{files.unchanged(file,original);const now=fs.lstatSync(lock,{bigint:true});need(same([now.dev,now.ino,now.birthtimeNs].map(String),identity)&&fs.readdirSync(lock).join(',')==='owner.json');fs.unlinkSync(file);fs.rmdirSync(lock);files.syncDirectory(root);};
}
function reconciliation(originalBytes,currentBytes,receiptBytes,id){
 const before=JSON.parse(originalBytes),current=JSON.parse(currentBytes),receipt=JSON.parse(receiptBytes);admitRecord(before,id);
 need(['attention','cleanup-deferred'].includes(before.state)&&!before.completionSha256&&fields(receipt,schema.$defs.reconciliation));
 keys(receipt.paths,['sourceRoot','workspace','output','originalDirectory']);keys(receipt.host,['sid','hardwareUuid']);need(fields(receipt.host,schema.$defs.host));
 for(const key of Object.keys(receipt.paths))need(receipt.paths[key]===before[key]);
 need(receipt.id===id&&receipt.originalOperationSha256===files.hash(originalBytes)&&receipt.reservationReleasedBytes===before.reservedBytes&&Number.isFinite(Date.parse(receipt.completedAt)));
 need(receipt.ancestors.length>=1&&receipt.ancestors.length<=4);const seen=new Set();
 for(const row of receipt.ancestors){keys(row,['path','identity','securitySha256']);canonical(row.path);need(!seen.has(row.path)&&typeof row.identity==='string'&&/^[a-f0-9]{8}:[0-9]+:[0-9]+$/.test(row.identity)&&HEX.test(row.securitySha256));seen.add(row.path);}
 need(json(before).equals(originalBytes)&&json(receipt).equals(receiptBytes)&&json({...before,state:MISSING_STATE,reconciliationSha256:files.hash(receiptBytes)}).equals(currentBytes));
 return {before,receipt};
}
function verifyReconciliation(originalBytes,currentBytes,receiptBytes,id){
 const {before,receipt}=reconciliation(originalBytes,currentBytes,receiptBytes,id),owned=sources();
 const operation=path.join(os.homedir(),'.aglit-ai','release-artifacts','.package-publication-staging',id,'operation.json');
 const result=native('recheck-missing',id,operation,{sha256:files.hash(currentBytes)},owned,receipt.host);
 need(result.registeredNamespaceAbsent===true&&result.logicalBytesUnlinked===0&&sources().head===owned.head);
 return before.reservedBytes;
}
function native(mode,id,operation,original,owned,expectedHost){
 const provider=fs.readFileSync(path.join(__dirname,'package-publication-windows-retirement.ps1'),'utf8'),start=provider.indexOf('using System;'),end=provider.indexOf("\n'@",start);need(start>=0&&end>start&&provider.indexOf('using System;',start+1)===-1);
 let type=provider.slice(start,end);need(type.split('(directory?0x20080u:').length===2);type=type.replace('(directory?0x20080u:','(directory?0x20081u:');
 const request={mode,stageId:id,operation,operationSha256:original.sha256,toolingRoot:ROOT,sourceFiles:owned.rows,typeSource:Buffer.from(type).toString('base64'),requesterPid:process.pid,node:process.execPath,expectedHost};
 const program=fs.readFileSync(path.join(__dirname,'retire-closed-windows-package-publication.ps1'));
 const bootstrap=String.raw`$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue';$r=[Console]::In.ReadToEnd()|ConvertFrom-Json;if((@($r.PSObject.Properties.Name|Sort-Object)-join ',')-cne'code,request'-or$r.code-isnot[string]-or$r.request-isnot[string]){exit 1};$b=[Convert]::FromBase64String($r.code);if($b.Length-lt1-or$b.Length-gt65536){exit 1};[Console]::SetIn([IO.StringReader]::new($r.request));. ([ScriptBlock]::Create([Text.UTF8Encoding]::new($false,$true).GetString($b)))`;
 const child=spawnSync('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(bootstrap,'utf16le').toString('base64')],{cwd:ROOT,windowsHide:true,encoding:'utf8',timeout:900000,maxBuffer:65536,input:JSON.stringify({code:program.toString('base64'),request:JSON.stringify(request)}),env:{SystemRoot:'C:\\Windows',WINDIR:'C:\\Windows',PATH:'C:\\Windows\\System32',PSModulePath:'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules'}});
 if(child.error||child.signal||child.status!==0||child.stderr){const match=typeof child.stderr==='string'&&/^windows-closed-copy-unavailable;phase=(request|compilation|parent|operation|identity|owner|source|census|assets|exclusive|intent|disposition|completion)\r?\n$/.exec(child.stderr);throw Error(match?'windows-closed-copy-'+match[1]+'-unavailable':'windows-closed-copy-native-unavailable');}
 const result=JSON.parse(child.stdout);need(result.nativePid===child.pid&&result.handlesClosed===true&&result.stageId===id&&result.operationSha256===original.sha256);
 return result;
}
async function perform(id,expectedSha,apply,fresh,expectedHost,missing=false,orphaned=false){
 const owned=sources(),root=path.join(os.homedir(),'.aglit-ai','release-artifacts','.package-publication-staging'),operation=path.join(root,id,'operation.json');
 const unlock=mutex(root);
 try{
  const original=files.read(operation);need(original&&original.sha256===expectedSha,'windows-closed-copy-operation-changed');const r=JSON.parse(original.bytes);need(json(r).equals(original.bytes));admitRecord(r,id);
  if(missing)need(['attention','cleanup-deferred'].includes(r.state));
  if(orphaned)need(!missing&&!fresh&&['staging','attention','cleanup-deferred'].includes(r.state)&&r.windowsRetirement&&r.workspaceIdentity&&r.outputIdentity&&path.dirname(path.dirname(r.originalDirectory))===path.join(r.sourceRoot,'release'),'windows-orphaned-copy-binding-required');
  if(fresh)need(r.owner.pid===process.pid&&r.sourceRoot===ROOT&&r.state==='attention');
  for(const [leaf,sha]of Object.entries(r.tooling))need(files.hash(Buffer.from(git(['show',r.sourceRevision+':scripts/deploy/'+leaf])))===sha,'windows-closed-copy-original-tooling-changed');
  const result=native(missing?(apply?'reconcile-missing':'inspect-missing'):orphaned?(apply?'apply-orphaned':'inspect-orphaned'):fresh?'fresh':apply?'apply':'inspect',id,operation,original,owned,expectedHost);
  need(sources().head===owned.head);files.unchanged(operation,original);
  if(missing){
   need(result.registeredNamespaceAbsent===true&&result.logicalBytesUnlinked===0);
   if(apply){
    const receipt=files.read(path.join(root,id,'reconciliation.json')),before=files.read(path.join(root,id,'operation-before-reconciliation.json'));need(before?.bytes.equals(original.bytes)&&receipt?.sha256===result.reconciliationSha256);
    const next=json({...r,state:MISSING_STATE,reconciliationSha256:receipt.sha256});reconciliation(before.bytes,next,receipt.bytes,id);files.replace(operation,next,original,()=>{const checked=native('recheck-missing',id,operation,original,owned,expectedHost);need(checked.registeredNamespaceAbsent===true&&checked.logicalBytesUnlinked===0);});
   }
   return {...result,inspectionSource:owned.head,disposition:apply?'reservation-reconciled':'registered-namespace-absent',originalObjectsVerified:false,globalObjectAbsenceVerified:false,historicalDescendantClosureVerified:false,publicationClaimed:false};
  }
  if(apply||fresh){
   need(result.removed===true&&HEX.test(result.completionSha256));
   const completion=files.read(path.join(root,id,'completion.json'));need(completion?.sha256===result.completionSha256);
   const c=JSON.parse(completion.bytes);need(c.kind==='aglit-package-publication-stage-complete-v1'&&c.id===id&&c.policy===(orphaned?schema.$defs.native.orphanedPolicy:schema.$defs.native.policy)&&c.originalOperationSha256===original.sha256&&c.nativeDescendantClosureVerified===false);
   if(orphaned)need(c.originalFilesVerified===0&&c.originalBuildRetained===false&&c.originalBuildAbsenceVerified===true);
   files.replace(operation,json({...r,state:'cleaned',completionSha256:completion.sha256}),original);
  }
  return {...result,inspectionSource:owned.head,disposition:apply||fresh?'removed':'eligible',originalBuildMutationPerformed:false,publicationClaimed:false,historicalDescendantClosureVerified:false};
 }finally{unlock();}
}
async function retire(options,missing=false,orphaned=false){
 need(process.platform==='win32'&&process.arch==='x64'&&fields(options,{...schema.$defs.options,properties:{...schema.$defs.options.properties,expectedHost:schema.$defs.host}}),'windows-closed-copy-options-required');canonical(options.configPath);
 const configSnapshot=files.read(options.configPath);need(configSnapshot?.sha256===options.configSha256);const config=JSON.parse(configSnapshot.bytes);
 need(config.stateDirectory===path.join(path.dirname(options.configPath),'state')&&Array.isArray(config.targets)&&config.targets.length>=1&&config.targets.length<=6);files.directory(config.stateDirectory,true);
 const lock=path.join(config.stateDirectory,'runner-lock.sqlite'),s=fs.lstatSync(lock);need(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1&&s.size===0&&fs.realpathSync(lock)===lock,'windows-closed-copy-original-queue-required');
 const queueStamp=value=>[value.dev,value.ino,value.birthtimeMs,value.mode,value.nlink,value.size].join(':');const queueBefore=queueStamp(s);
 const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(lock);let acquired=false;
 try{db.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE');acquired=true;need(queueStamp(fs.lstatSync(lock))===queueBefore,'windows-closed-copy-original-queue-changed');files.unchanged(options.configPath,configSnapshot);const result=await perform(options.stageId,options.operationSha256,options.apply,false,options.expectedHost,missing,orphaned);need(queueStamp(fs.lstatSync(lock))===queueBefore,'windows-closed-copy-original-queue-changed');files.unchanged(options.configPath,configSnapshot);return {...result,originalQueueExclusive:true};}
 finally{if(acquired)db.exec('ROLLBACK');db.close();}
}
async function fresh(token,record,expectedOperation){const expectedHost=require('./package-publication-windows-retirement.cjs').consumeFailure(token,record,expectedOperation);return perform(record.id,expectedOperation.sha256,true,true,expectedHost);}
module.exports={retire:options=>retire(options),retireOrphanedCopy:options=>retire(options,false,true),reconcileMissing:options=>retire(options,true),fresh,admitRecord,verifyReconciliation};
