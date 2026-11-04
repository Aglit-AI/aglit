'use strict';
// Read-only selector projection for new normal Mac package components.
// A partial authority inventory is a deferral, never absence-of-use evidence.
// Inspection stops at 4,096 controls, 16 MiB or 30 seconds. Any bound defers.
const fs=require('node:fs'),path=require('node:path');
const files=require('./package-receipt-files.cjs');
const allocations=require('./package-output-allocation.cjs');
const receipts=require('./package-build-receipt.cjs');
const uses=require('./package-output-use.cjs');
const readerPolicy=require('./package-output-reader-policy.cjs');
const lifecycle=require('./package-output-lifecycle.cjs');
const {spawnSync}=require('node:child_process');
const {need,hash}=files;
const UUID=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const SHA=/^[a-f0-9]{64}$/,SOURCE=/^[a-f0-9]{40}$/;
const snapshots=new WeakMap();
const selectedHostParsers=new WeakMap();
const HOST_INPUT_CONTRACT_FALLBACK=Object.freeze({
 'packages/host-app/scripts/cd-native-inputs.cjs':'e618d4996ae10b9f9d73e457af1cc0670053f3e80d698edda61c8088db3a1ceb',
 'packages/host-app/scripts/cd-native-inputs.schema.json':'b599e87c619fa550e0ebc1cdf01ba4e4f74d5814098c6bc4f1e10c7d60aec575',
 'packages/host-app/scripts/cd-native-inputs-v2.schema.json':'c039fde97b2110a5d38668953a8ee9f4ddf7d2d2e791a82f41eaab1068075628',
});
const controllerSourceContexts=new WeakMap();
const captureDependencyContexts=new WeakMap();
const object=v=>v&&typeof v==='object'&&!Array.isArray(v);
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
function exactPath(p){need(typeof p==='string'&&p.length<=4096&&path.isAbsolute(p)&&path.normalize(p)===p&&!/[\x00-\x1f\x7f]/.test(p),'Exact absolute reference path required');return p;}
function overlaps(a,b){exactPath(a);exactPath(b);return a===b||a.startsWith(b+path.sep)||b.startsWith(a+path.sep);}
function strictKeys(v,required,optional=[]){need(object(v)&&required.every(k=>Object.hasOwn(v,k))&&Object.keys(v).every(k=>required.includes(k)||optional.includes(k)),'Unknown reference schema');}
function canonicalValue(value){return JSON.stringify(value,(_,v)=>object(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);}
// The native observer hashes Python's ensure_ascii JSON argument encoding.
// Preserve that exact closed string-array protocol, including Unicode paths.
function sourceArgumentDigest(argv){return hash(JSON.stringify(argv).replace(/[\u007f-\uffff]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0')));}
function runtimeGeneration(g){
 strictKeys(g,['id','appPath','status'],['initialSetup','updaterPolicy','publicUpdateBuild','developmentEntryPath','runtimeReleasePath','runtimeBuildInfo','mainPort','remotePort','pid','startedAt','promotedAt','preparedAt','drainingSince','stoppedAt','retirementPending','retirementVerifiedAt','rollbackBundleRetained','rollbackBuildIdentity','deployServing','deployCleanup','lastHealth','lastError','desktopCaptureReady','desktopCaptureProbeFailureCount','connectedWebRtcPeerSessionIds','requiresReplacementWebRtcPeer']);need(typeof g.id==='string'&&g.id.length>0&&g.id.length<=256&&['starting','ready','draining','stopped','failed'].includes(g.status),'Unknown durable runtime generation status');exactPath(g.appPath);return g;
}
function stamp(s){return ['dev','ino','mode','uid','gid','nlink','size','birthtimeNs','mtimeNs','ctimeNs'].map(k=>String(s[k]));}
function readControl(filename,controls,{optional=false,maximum=1048576,canonicalJson=false,json=true}={}){
 exactPath(filename);files.canonical(filename);if(controls.budget)need(Date.now()<controls.budget.deadline&&controls.length<controls.budget.maximumControls,'Reference control inspection bound reached');let named;
 try{named=fs.lstatSync(filename,{bigint:true});}catch(error){if(error.code==='ENOENT'&&optional){controls.push({path:filename,absent:true});return null;}throw error;}
 need(named.isFile()&&named.nlink===1n&&[0n,BigInt(process.getuid())].includes(named.uid)&&!(named.mode&0o022n)&&named.size>0n&&named.size<=BigInt(maximum),'Unknown reference control protected');
 if(controls.budget&&!controls.budget.captureDependency){controls.budget.bytes+=Number(named.size);need(controls.budget.bytes<=controls.budget.maximumBytes,'Reference byte inspection bound reached');}
 const fd=fs.openSync(filename,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
 try{
  need(equal(stamp(fs.fstatSync(fd,{bigint:true})),stamp(named)),'Reference control changed opening');const raw=fs.readFileSync(fd);
  need(BigInt(raw.length)===named.size&&equal(stamp(fs.fstatSync(fd,{bigint:true})),stamp(named))&&equal(stamp(fs.lstatSync(filename,{bigint:true})),stamp(named)),'Reference control changed reading');
  const value=json?JSON.parse(raw):null;need(!json||object(value),'Reference control object required');
  // Original new capsules are written by JSON.stringify + newline; requiring
  // those exact bytes also rejects duplicate keys and unrecognized encodings.
  if(canonicalJson)need(Buffer.from(JSON.stringify(value)+'\n').equals(raw),'Noncanonical original reference control protected');
  const control={path:filename,sha256:hash(raw),native:stamp(named),...(!json?{readerSource:true}:{})};if(controls.budget?.captureDependency){const key=JSON.stringify([filename,control.native,control.sha256]);if(!controls.budget.byteIdentities.has(key)){controls.budget.bytes+=raw.length;need(controls.budget.bytes<=controls.budget.maximumBytes,'Reference byte inspection bound reached');controls.budget.byteIdentities.add(key);}}controls.push(control);return {value,control,...(!json?{source:raw.toString('utf8')}:{})};
 }finally{fs.closeSync(fd);}
}
function ref(rows,control,referenceKind,exact,extra={}){
 rows.push({authorityKind:control.authorityKind,controlPath:control.path,controlSHA:control.sha256,referenceKind,exactPath:exactPath(exact),...extra});
}
function unknown(rows,family,reason,control){rows.push({family,reason,...(control?{controlPath:control.path,controlSHA:control.sha256}:{} )});}
/** Pure typed projectors. Callers must supply ORIGINAL selected controls;
 * historical audit records are provenance, not permanently selected inputs. */
const supersededCaptureOperations=new WeakSet();
// Only a closed, superseded automatic capture can retire its private receipt
// selector. Current config receipts, explicit bases and registered readers are
// projected independently. Unknown journals keep the saved selector live.
function closedSupersededCaptureOperation(operation,home,controls){
 if(!['built','build-attention'].includes(operation.state))return false;
 let journal;
 try{
  const config=readControl(path.join(home,'.aglit-ai/package-cd/config.json'),controls),v=config.value;
  need(typeof v.stateDirectory==='string'&&Array.isArray(v.targets),'Original PackageCD configuration required');
  const pool=path.join(exactPath(v.stateDirectory),'build-attempts'),relative=path.relative(pool,exactPath(operation.sourceRoot)),parts=relative.split(path.sep);
  need(parts.length===3&&parts[2]==='source'&&/^[a-z0-9][a-z0-9-]{0,63}$/.test(parts[0])&&UUID.test(parts[1])&&path.join(pool,...parts)===operation.sourceRoot,'Exact captured operation source required');
  const [targetId,requestId]=parts,targets=v.targets.filter(t=>t.id===targetId&&t.package==='packages/'+operation.packageName&&(!t.platform||t.platform==='darwin'));
  need(targets.length===1&&operation.stateFile===path.join(operation.sourceRoot,'.deploy-state',operation.packageName+'-package.json'),'Exact captured package selector required');
  const api=require('../../packages/pipeline-app/scripts/package-cd-build-current.cjs');journal=api.createBuildJournal(v.stateDirectory,true);
  need(journal&&typeof journal.closedDependencyCaptures==='function','Original closed capture lookup unavailable');
  const result=journal.closedDependencyCaptures(targetId,{requestId});
  need(result?.kind==='aglit-package-cd-closed-dependency-captures-v1'&&result.version===1&&result.targetId===targetId&&result.currentRequestId!==requestId&&result.donorRequestId!==requestId&&result.chain.length===1,'Current/donor/unknown capture selector remains protected');
  const closed=result.chain[0],f=closed.event?.failedOccurrence;
  need(closed.requestId===requestId&&closed.directory===operation.sourceRoot&&!closed.unstarted&&f&&f.stateFile===path.join(pool,targetId,requestId,'state.json')&&SOURCE.test(closed.sourceCommit)&&SHA.test(closed.sourceProofSha256)&&SHA.test(closed.eventSha256),'Original closed capture source required');
  const git=(args)=>{const r=spawnSync('/usr/bin/git',['--no-optional-locks','-c','core.fsmonitor=false','-C',operation.sourceRoot,...args],{encoding:'utf8',timeout:3000,maxBuffer:8192,env:{...process.env,GIT_NO_LAZY_FETCH:'1',GIT_OPTIONAL_LOCKS:'0',GIT_TERMINAL_PROMPT:'0',GIT_NO_REPLACE_OBJECTS:'1'}});need(!r.error&&!r.signal&&r.status===0&&!r.stderr,'Original closed capture Git source changed');return r.stdout.trim();};
  need(git(['rev-parse','HEAD'])===closed.sourceCommit,'Closed capture advanced again');git(['merge-base','--is-ancestor',operation.source,closed.sourceCommit]);
  for(const [file,digest]of [[f.archiveFile,f.archiveSha256],[f.admissionFile,f.admissionSha256]]){const c=readControl(exactPath(file),controls,{maximum:1048576,json:false});need(c.control.sha256===digest,'Original closed capture archive changed');}
  controls.push({path:path.join(v.stateDirectory,'build-current.sqlite'),supersededCaptureSelector:{targetId,requestId,currentRequestId:result.currentRequestId,donorRequestId:result.donorRequestId,currentRecordSha256:result.currentRecordSha256,eventSha256:closed.eventSha256,sourceProofSha256:closed.sourceProofSha256,sourceCommit:closed.sourceCommit,selectorPath:operation.stateFile,receiptFileRetired:false}});
  return true;
 }catch(error){controls.push({path:operation.stateFile,captureSelectorPreserved:true,reason:'original-closed-successor-unavailable-or-current'});return false;}
 finally{journal?.close();}
}
function projectKnownAuthority(kind,value,provenance={}){
 need(object(value)&&object(provenance),'Typed original authority required');
 const control={authorityKind:kind,path:provenance.path||'/unselected-typed-fixture',sha256:provenance.sha256||'0'.repeat(64)};
 exactPath(control.path);need(SHA.test(control.sha256),'Exact control digest required');
 const references=[],unknownReaders=[],discover=[];
 try{
  if(kind==='package-build-receipt'){
   const packageName=provenance.packageName;receipts.validateBuild(value,packageName,'mac');for(const asset of value.assets)ref(references,control,'selected-package-asset',path.join(value.directory,asset.name),{sourceSha:value.source,packageName,assetSha256:asset.sha256});
  }else if(kind==='normal-package-operation'){
   need(value.kind==='aglit-native-package-build-operation-v1'&&value.version===1&&UUID.test(value.id)&&['desktop-app','host-app'].includes(value.packageName)&&value.platform==='mac'&&SOURCE.test(value.source),'Unknown original native package operation');strictKeys(value,['kind','version','id','action','packageName','platform','sourceRoot','source','marketingVersion','stateFile','resourceJobId','outputSuffix','plannedOutputs','createdAt','owner','previousReceiptSha256','state','selectReceipt','outputLifecycleVersion','allocationSha256'],['builtReceiptSha256','selectedReceiptSha256','selectedReceiptPublished','finishedAt','nativeDescendantClosureVerified','sourceAdmission']);
   if(value.sourceAdmission!==undefined){
    strictKeys(value.sourceAdmission,['reference','admission']);strictKeys(value.sourceAdmission.reference,['file','sha256']);
    const {reference,admission}=value.sourceAdmission,parsed=require('./package-source-policy.cjs').parseAdmission(admission);
    need(SHA.test(reference.sha256)&&reference.file===path.join(path.dirname(parsed.stateFile),'source-admissions',parsed.id+'.json')&&parsed.package===value.packageName&&parsed.platform===value.platform&&parsed.source===value.source&&parsed.sourceRoot===value.sourceRoot&&Date.parse(parsed.admittedAt)<=Date.parse(value.createdAt),'Original operation source admission differs');
   }
   strictKeys(value.plannedOutputs,['workspace','outputDirectory','customerOutput','controllerOutput']);
   need(['building','selecting','built','build-attention'].includes(value.state),'Unknown package operation state');
   // Only unresolved producers/selectors pin planned output. A completed
   // historical built receipt or previous receipt does not pin itself forever.
   if(provenance.nativeProducerClosed!==true||['building','selecting'].includes(value.state)){for(const [role,p]of Object.entries(value.plannedOutputs))if(p!==null)ref(references,control,'unresolved-package-'+role,p,{operationId:value.id,sourceSha:value.source,state:value.state});unknown(unknownReaders,'native-package-producer','Producer/native custody or input handoff remains unresolved',control);}else if(value.state==='selecting')unknown(unknownReaders,'native-package-selector','Receipt selection remained interrupted after producer closure',control);
   exactPath(value.stateFile);if(!supersededCaptureOperations.has(value))discover.push({kind:'package-build-receipt',path:value.stateFile,packageName:value.packageName,optional:true});
   if(value.outputLifecycleVersion!==1||!SHA.test(value.allocationSha256||''))unknown(unknownReaders,'legacy-package-operation','Original output lacks adopted lifecycle/read admission',control);
  }else if(kind==='pipeline-config'){
   need(typeof value.stateDirectory==='string','Configured Pipeline state directory required');exactPath(value.stateDirectory);
   if(value.runtimeRelease!==undefined){need(object(value.runtimeRelease),'Unknown runtimeRelease selector');if(value.runtimeRelease.baselineRoot!==undefined)ref(references,control,'configured-native-delta-baseline',value.runtimeRelease.baselineRoot);}
   // Configuration of an artifact pool is not a live reference to every file
   // in that pool. Job/current release selection needs its typed adapter.
   if(provenance.configuredJobsProjected!==true)unknown(unknownReaders,'pipeline-current-and-queued-jobs','Configured job/current release projection required',control);
   for(const [key,maximum,parse]of [['hostControllerProducers',100,v=>require('./pipeline-host-producer.cjs').parse(v)],['hostControllerProducerRecipes',20,v=>require('./pipeline-host-producer-admission.cjs').parseRecipe(v)]])if(value[key]!==undefined){need(Array.isArray(value[key])&&value[key].length<=maximum,'Bounded configured native producers required');for(const raw of value[key]){const producer=parse(raw);if(producer.platform==='mac')for(const [name,pin]of Object.entries(producer.inputs)){ref(references,control,'configured-host-native-base',pin.path,{inputName:name,inputSha256:pin.sha256});discover.push({kind:'pinned-host-native-input',path:exactPath(pin.path),inputName:name,expectedSha256:pin.sha256,readerSourceRoot:value.repo});}}}
  }else if(kind==='stored-host-producer-admission'){
   strictKeys(value,['kind','createdAt','admission','recipe']);need(value.kind==='aglit-pipeline-host-producer-admission-v1'&&Number.isSafeInteger(value.createdAt)&&value.createdAt>0&&value.createdAt<=Date.now()+120000,'Unknown original reusable Host admission');const api=require('./pipeline-host-producer-admission.cjs'),recipe=api.parseRecipe(value.recipe),admission=api.parseReference(value.admission);need(canonicalValue(api.reference(recipe,admission.sourceCommit,admission.sourceTree))===canonicalValue(admission)&&path.basename(control.path)===admission.admissionSha256+'.json','Stored Host recipe/admission binding differs');
   const revoked=provenance.revokedRecipeDigests??[];need(Array.isArray(revoked)&&revoked.length<=100&&new Set(revoked).size===revoked.length&&revoked.every(v=>SHA.test(v)),'Unknown Host recipe revocation authority');if(!revoked.includes(admission.recipeSha256)&&recipe.platform==='mac')for(const [name,pin]of Object.entries(recipe.inputs)){ref(references,control,'reusable-host-admission-input',pin.path,{inputName:name,inputSha256:pin.sha256,admissionSha256:admission.admissionSha256});discover.push({kind:'pinned-host-native-input',path:exactPath(pin.path),inputName:name,expectedSha256:pin.sha256,reusableAdmission:true});}
  }else if(kind==='pipeline-resource-lifecycle'){
   strictKeys(value,['version','kind','jobId','source','resourceId','outputs','createdAt','leaseSha256','owner','children','observedChildren','sourceRoot','laneLock','publication','completionAcknowledged','completionProof','executionFinishedAt','success','finished','publicationSettlement','retainedReceipt']);
   need(value.version===1&&value.kind==='aglit-pipeline-resource-lifecycle-v1'&&UUID.test(value.jobId)&&SOURCE.test(value.source)&&['public-worker','testflight','google-play','website','web-app','customer-download-mac','customer-download-win'].includes(value.resourceId)&&SHA.test(value.leaseSha256)&&Number.isSafeInteger(value.createdAt)&&value.createdAt>=0&&typeof value.finished==='boolean'&&typeof value.completionAcknowledged==='boolean'&&['unknown','pending','settled'].includes(value.publication)&&(value.success===null||typeof value.success==='boolean'),'Unknown original resource lifecycle');
   exactPath(value.outputs);need(!provenance.jobId||value.jobId===provenance.jobId,'Resource job directory binding changed');need(!provenance.outputs||value.outputs===provenance.outputs,'Resource output directory binding changed');for(const k of ['sourceRoot','laneLock'])if(value[k]!==null)exactPath(value[k]);
   const processRecord=p=>{strictKeys(p,['pid','birth','commandSha256','occurrenceId','closed']);need(Number.isSafeInteger(p.pid)&&p.pid>0&&typeof p.birth==='string'&&p.birth.length>0&&p.birth.length<=128&&SHA.test(p.commandSha256)&&(p.occurrenceId===null||UUID.test(p.occurrenceId))&&typeof p.closed==='boolean','Unknown original resource native occurrence');};processRecord(value.owner);need(Array.isArray(value.children)&&value.children.length<=256&&Array.isArray(value.observedChildren)&&value.observedChildren.length<=256,'Bounded resource native custody required');for(const p of [...value.children,...value.observedChildren])processRecord(p);
   need(value.owner.occurrenceId===null&&!value.owner.closed&&value.observedChildren.every(p=>p.occurrenceId!==null)&&value.children.every(p=>!p.closed&&value.observedChildren.some(q=>q.occurrenceId===p.occurrenceId&&q.pid===p.pid&&!q.closed)),'Resource native occurrence binding differs');
   const c=value.completionProof,z=value.publicationSettlement,r=value.retainedReceipt;need(value.completionAcknowledged===Boolean(c)&&(!c?value.success===null:true),'Resource completion flag differs');if(c){strictKeys(c,['jobId','source','resourceId','state','leaseSha256','updatedAt','observedAt']);need(c.jobId===value.jobId&&c.source===value.source&&c.resourceId===value.resourceId&&c.leaseSha256===value.leaseSha256&&['succeeded','uncertain','failed'].includes(c.state)&&[c.updatedAt,c.observedAt].every(n=>Number.isSafeInteger(n)&&n>=0)&&value.success===(c.state==='succeeded'),'Resource completion binding differs');}
   need(value.finished===(value.executionFinishedAt!==null)&&(value.executionFinishedAt===null||Number.isSafeInteger(value.executionFinishedAt)&&value.executionFinishedAt>=0),'Resource finish binding differs');if(r){strictKeys(r,['file','sha256','bytes']);need(r.file==='resource-completion-receipt.json'&&SHA.test(r.sha256)&&Number.isSafeInteger(r.bytes)&&r.bytes>0&&r.bytes<=1048576,'Unknown resource retained receipt');}
   if(z){strictKeys(z,['kind','jobId','source','resourceId','outcome','receiptDigest','verifiedAt']);need(z.kind==='aglit-authoritative-resource-settlement-v1'&&z.jobId===value.jobId&&z.source===value.source&&z.resourceId===value.resourceId&&c&&r&&value.publication==='settled'&&z.receiptDigest===r.sha256&&['settled-success','settled-failure-no-publication'].includes(z.outcome)&&value.success===(z.outcome==='settled-success')&&Number.isSafeInteger(z.verifiedAt)&&z.verifiedAt>=0,'Resource settlement binding differs');}need(value.publication!=='settled'||z,'Resource settlement missing');
   const selected=provenance.currentResourceSelected===true||!value.finished&&provenance.authoritativeUnselected!==true;
   if(selected){ref(references,control,'unresolved-resource-output',value.outputs,{jobId:value.jobId,resourceId:value.resourceId,sourceSha:value.source});if(!value.finished)unknown(unknownReaders,'unresolved-resource-producer','Original resource producer/native custody remains unresolved',control);}
   if(['customer-download-mac','customer-download-win'].includes(value.resourceId))discover.push({kind:'customer-download-intent',path:path.join(value.outputs,'customer-download-intent.json'),optional:true,jobId:value.jobId,source:value.source,resourceId:value.resourceId,currentResourceSelected:selected});
  }else if(kind==='customer-download-intent'){
   strictKeys(value,['version','kind','jobId','source','sourceTree','resourceId','platform','versionString','inputSha256','storage','phase','releaseDirectory','assets','qualification','verifier','operations','metadata','backend']);need(value.version===1&&value.kind==='aglit-customer-download-intent-v1'&&UUID.test(value.jobId)&&SOURCE.test(value.source)&&SOURCE.test(value.sourceTree)&&SHA.test(value.inputSha256)&&['customer-download-mac','customer-download-win'].includes(value.resourceId)&&value.platform===(value.resourceId==='customer-download-mac'?'mac':'win')&&/^\d+\.\d+\.\d+$/.test(value.versionString)&&value.storage==='r2'&&['preparing','byte-verified','native-qualified','staging','staged','publication-attempted','published','serving-verified'].includes(value.phase),'Unknown original customer download intent');
   for(const k of ['jobId','source','resourceId'])need(provenance[k]===undefined||value[k]===provenance[k],'Original resource intent binding changed');need(Array.isArray(value.assets)&&value.assets.length<=6&&Array.isArray(value.operations)&&value.operations.length<=4096&&new Set(value.operations.map(o=>o?.key)).size===value.operations.length,'Bounded original customer intent required');
   const prefix='desktop/customer-releases/'+value.platform,stem='Aglit.Customer-'+value.versionString+'-'+(value.platform==='mac'?'mac-arm64':'windows-x64'),names=value.platform==='mac'?[stem+'.dmg',stem+'.zip',stem+'.zip.blockmap','latest-mac.yml','customer-installer.json','SHA256SUMS']:[stem+'.exe','customer-installer-windows.json'];for(const o of value.operations){strictKeys(o,['key','sha256','size','state']);const assets=prefix+'/versions/v'+value.versionString+'/assets/',name=typeof o.key==='string'&&o.key.startsWith(assets)?o.key.slice(assets.length):null;need(typeof o.key==='string'&&o.key.length<600&&(o.key===prefix+'/latest.json'||o.key===prefix+'/versions/v'+value.versionString+'/publication.json'||name!==null&&names.some(a=>name===a||name===a+'.parts/manifest.json'||name.startsWith(a+'.parts/')&&/^[0-9]{6}$/.test(name.slice((a+'.parts/').length))))&&SHA.test(o.sha256)&&Number.isSafeInteger(o.size)&&o.size>0&&o.size<=17*1024**2&&['pending','verified'].includes(o.state),'Unknown original customer write intent');}
   if(value.releaseDirectory!==null){exactPath(value.releaseDirectory);if(provenance.currentResourceSelected===true)ref(references,control,'selected-customer-download-input',value.releaseDirectory,{jobId:value.jobId,sourceSha:value.source,resourceId:value.resourceId});}
  }else if(kind==='package-cd-config'){
   strictKeys(value,['branch','stateDirectory','intervalSeconds','targets'],['report']);need(typeof value.branch==='string'&&/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(value.branch)&&Number.isInteger(value.intervalSeconds)&&value.intervalSeconds>=15&&value.intervalSeconds<=3600,'Unknown PackageCD configuration');
   need(typeof value.stateDirectory==='string'&&Array.isArray(value.targets)&&value.targets.length>0&&value.targets.length<=32,'Configured PackageCD targets required');exactPath(value.stateDirectory);
   for(const target of value.targets){
    strictKeys(target,['id','directory','package','stages'],['platform','inputs','buildScript','rootScriptScope','nativeBuildInput','macNotaryProfile']);need(object(target)&&typeof target.id==='string'&&/^[A-Za-z0-9._-]+$/.test(target.id)&&typeof target.package==='string','Unknown PackageCD target');exactPath(target.directory);
    if(target.macNotaryProfile!==undefined)need(target.package==='packages/desktop-app'&&target.platform==='darwin'&&typeof target.macNotaryProfile==='string'&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(target.macNotaryProfile),'Unknown Mac Desktop notarization profile');
    const name=path.posix.basename(target.package);
    if(['desktop-app','host-app'].includes(name))discover.push({kind:'package-build-receipt',path:path.join(target.directory,'.deploy-state',name+'-package.json'),packageName:name,optional:true});
    if(target.nativeBuildInput!==undefined){need(name==='host-app'&&target.platform==='darwin'&&(target.buildScript??'build')==='build','Unknown Host native input selector');ref(references,control,'configured-host-native-input-descriptor',target.nativeBuildInput);discover.push({kind:'host-native-build-input',path:exactPath(target.nativeBuildInput),readerSourceRoot:target.directory});}
    discover.push({kind:'package-cd-target-state',path:path.join(value.stateDirectory,target.id+'.json'),optional:true,target:target.id,expectedPackage:target.package});
   }
   if(provenance.cdCapturedProjected!==true)unknown(unknownReaders,'package-cd-build-current-and-dispatch','Captured/current/queued journal source selection required',control);
  }else if(kind==='host-native-build-input'){
   // Reuse the actual pure parser, including its closed v1/v2 field inventory.
   const parser=selectedHostParsers.get(provenance)??require('../../packages/host-app/scripts/cd-native-inputs.cjs').parse;const parsed=parser(JSON.stringify(value));for(const [name,pin]of Object.entries(parsed.inputs)){ref(references,control,'selected-host-native-base',pin.path,{inputName:name,inputSha256:pin.sha256});discover.push({kind:'pinned-host-native-input',path:exactPath(pin.path),inputName:name,expectedSha256:pin.sha256,readerSourceRoot:provenance.readerSourceRoot});}
  }else if(kind==='package-cd-target-state'){
   if(Object.keys(value).length){need(typeof value.phase==='string'&&['not-run','idle','building','ready','deploying','paused','waiting','attention','build-failed'].includes(value.phase),'Unknown PackageCD phase');}
   // These actual target state records select revisions/stages, not arbitrary
   // artifact paths. Their admitted source comes from build-current journals.
   // Captured source receipt is loaded by the read-only build-current adapter.
  }else if(kind==='runtime-generations'){
   strictKeys(value,['generations'],['rollbackGenerationId','activeGenerationId','lastPromotedGeneration','sessionPins','updatedAt','revision']);need(object(value.generations),'Unknown durable runtime generations');
   need(Object.keys(value.generations).length<=256&&(value.sessionPins===undefined||object(value.sessionPins)),'Bounded runtime selector required');for(const k of ['activeGenerationId','rollbackGenerationId'])need(value[k]===undefined||value[k]===null||typeof value[k]==='string'&&value[k].length>0&&value[k].length<=256,'Malformed runtime selector');const pins=Object.values(value.sessionPins||{});need(pins.length<=10000&&pins.every(v=>typeof v==='string'&&v.length>0&&v.length<=256),'Unknown current session-generation pins');const selected=new Set([value.activeGenerationId,value.rollbackGenerationId,...pins].filter(v=>typeof v==='string'));for(const id of selected)need(Object.hasOwn(value.generations,id),'Selected runtime generation is missing');
   for(const [id,g]of Object.entries(value.generations)){
    runtimeGeneration(g);need(id===g.id,'Runtime generation key/id binding differs');
    if(selected.has(id)||['starting','ready','draining'].includes(g.status))for(const field of ['appPath','runtimeReleasePath','developmentEntryPath'])if(g[field]!==undefined&&g[field]!==null)ref(references,control,'runtime-'+field,g[field],{generationId:id,status:g.status||'unknown'});
   }
   if(value.lastPromotedGeneration!==undefined&&value.lastPromotedGeneration!==null){runtimeGeneration(value.lastPromotedGeneration);for(const field of ['appPath','runtimeReleasePath','developmentEntryPath'])if(value.lastPromotedGeneration[field]!==undefined&&value.lastPromotedGeneration[field]!==null)ref(references,control,'runtime-recovery-'+field,value.lastPromotedGeneration[field],{generationId:value.lastPromotedGeneration.id||'unknown'});}
   // Actual native inode/open/map closure remains an independent mandatory gate.
  }else if(kind==='archive-candidate-receipt'){
   need(SOURCE.test(value.sha)&&object(value.payloads),'Unknown archive candidate');
   if(value.version===2){
    strictKeys(value,['version','sha','payloads']);need(Object.keys(value.payloads).length>0&&Object.keys(value.payloads).every(p=>['mac','win'].includes(p)),'Unknown archive candidate platform');
    for(const [platform,p]of Object.entries(value.payloads)){strictKeys(p,['mode','archive','sha256']);need(p.mode==='full'&&p.archive===platform+'/release.zip'&&SHA.test(p.sha256),'Unknown archive ZIP binding');ref(references,control,'delta-installer-zip',path.join(path.dirname(control.path),p.archive),{sourceSha:value.sha,assetSha256:p.sha256,platform});}
   }else if(value.version===1){
    for(const p of Object.values(value.payloads)){need(object(p)&&typeof p.sourceApp==='string'&&p.sourceApp.startsWith(path.dirname(control.path)+path.sep),'Legacy candidate escaped its owned payload prefix');ref(references,control,'legacy-delta-raw-app',p.sourceApp,{sourceSha:value.sha});}
    // The original v1 readCandidate validates this exact candidate-directory prefix; no external rawApp path is accepted.
   }else if(value.version===3){need(typeof value.baselineReleaseId==='string'&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value.baselineReleaseId),'Unknown compiled baseline release ID');const candidates=path.dirname(path.dirname(path.dirname(control.path)));ref(references,control,'compiled-native-baseline',path.join(candidates,value.baselineReleaseId,'payload'));}else throw Error('Unknown candidate receipt version');
  }else if(kind==='controller-archive-operation'){
   need(Array.isArray(value.archives)&&value.archives.length>0&&value.archives.length<=16&&typeof value.candidateState==='string','Unknown controller archive operation');exactPath(value.candidateState);
   for(const a of value.archives){need(object(a)&&SOURCE.test(a.source)&&SHA.test(a.sha256)&&SHA.test(a.parentReceiptDigest)&&typeof a.releaseId==='string'&&/^[A-Za-z0-9._-]+$/.test(a.releaseId),'Unknown explicit controller ZIP input');ref(references,control,'explicit-controller-delta-zip',a.archive,{sourceSha:a.source,assetSha256:a.sha256,receiptDigest:a.parentReceiptDigest,releaseId:a.releaseId});discover.push({kind:'archive-candidate-receipt',path:path.join(value.candidateState,'candidates',a.releaseId,'payload/receipt.json')});}
   if(provenance.fixedInputCodeVerified!==true)unknown(unknownReaders,'frozen-controller-source','An explicit ZIP input does not prove all frozen reader code is adopted',control);
  }else if(kind==='customer-native-archive-plan'){
   strictKeys(value,['kind','state','sourceCommit','releaseDirectory','artifactOutputId','appPath','futureUrl']);need(value.kind==='aglit-task-private-native-archive-plan-v1'&&value.state==='planned'&&SOURCE.test(value.sourceCommit),'Unknown native archive plan');exactPath(value.releaseDirectory);need(value.appPath===path.join(value.releaseDirectory,'mac-arm64/Aglit AI.app'),'Unknown native archive App scope');ref(references,control,'selected-native-archive-app',value.appPath,{sourceSha:value.sourceCommit});
  }else if(kind==='customer-native-archive-input'){
   strictKeys(value,['kind','sourceCommit','toolingSourceCommit','appPath','outputId','url']);need(value.kind==='aglit-customer-mac-native-guest-archive-input-v2'&&SOURCE.test(value.sourceCommit)&&SOURCE.test(value.toolingSourceCommit),'Unknown native archive input');ref(references,control,'selected-native-archive-app',value.appPath,{sourceSha:value.sourceCommit});
  }else unknown(unknownReaders,kind,'Unqualified typed selector family',control);
 }catch(error){unknown(unknownReaders,kind,'Malformed/unknown typed authority: '+String(error.message).slice(0,300),control);}
 return {references,unknownReaders,discover,complete:unknownReaders.length===0};
}
function selectedContexts(home,artifactRoot,{captureDependencies=false}={}){
 const script=String.raw`import os,sys,json,hashlib,plistlib,stat,subprocess,re,time,ctypes,struct,runpy
from pathlib import Path
H=Path(sys.argv[1]);R=Path(sys.argv[2]);rows=[];configs=[];scripts=[];selectedScripts=[];frozenScripts=[];unknown=[];capture_dependencies=sys.argv[4]=='capture-dependencies'
occurrence=runpy.run_path(sys.argv[3])['occurrence']
suffixes=['scripts/deploy/'+n for n in ['github-package-release.cjs','package-publication-stage.cjs','desktop-release-storage.cjs','verify-package-release-cohort.cjs','pipeline-release-archive-copy.cjs','pipeline-artifacts.cjs','build-github-package.cjs','pipeline-runner.cjs','pipeline-private-proxy.cjs','pipeline-resource-inspector.cjs','pipeline-device-service.cjs','pipeline-customer-download-release.cjs','pipeline-resource-release.cjs','pipeline-resource-recovery.cjs']]+['packages/pipeline-app/scripts/package-cd.cjs','packages/desktop-app/scripts/deploy.js','packages/host-app/scripts/deploy.js']
def selected_script(p):return isinstance(p,str)and p.startswith('/')and any(p.endswith('/'+n)for n in suffixes)
def package_cd_finite(script,args):
 try:i=args.index(script)
 except ValueError:return None
 options={};tail=args[i+1:]
 if len(tail)%2:return None
 for n in range(0,len(tail),2):
  key,value=tail[n:n+2]
  if key not in ['--config','--target','--package-worker','--dispatch-reserved']or key in options:return None
  if key=='--config':valid=value.startswith('/')and len(value)<=4096
  elif key=='--dispatch-reserved':valid=bool(re.fullmatch(r'[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}',value))
  else:valid=bool(re.fullmatch(r'[a-z0-9][a-z0-9-]{0,63}',value))
  if not valid:return None
  options[key]=value
 if '--config'not in options or '--target'not in options:return None
 if '--package-worker'in options and('--dispatch-reserved'in options or options['--package-worker']not in ['desktop-app','host-app']):return None
 return {'kind':'package-cd-finite-delegation','configPath':options['--config'],'targetId':options['--target'],'packageWorker':options.get('--package-worker'),'reservationId':options.get('--dispatch-reserved')}
def capture_package_mode(script,args):
 try:i=args.index(script)
 except ValueError:return None
 tail=args[i+1:]
 if len(tail)!=4 or tail[0]!='--config'or not tail[1].startswith('/'):return None
 if tail[2]not in ['--controller-generation','--dispatch-reserved','--package-worker']:return None
 mode=tail[2][2:];value=tail[3]
 if mode in ['controller-generation','dispatch-reserved']:valid=bool(re.fullmatch(r'[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}',value))
 elif mode=='package-worker':valid=value in ['desktop-app','host-app','public-api','web-app','model-proxy-service','mobile-app']
 else:return None
 if not valid:return None
 relay=i==8 and mode=='dispatch-reserved'and len(args)>=9 and args[1].endswith('/scripts/deploy/with-heavy-deploy-lease.js')and args[2:5]==['--label','package-cd-dispatch','--dispatch-stop-file']and args[5].startswith('/')and args[6]=='--'and args[7].startswith('/')
 if i!=1 and not relay:return None
 return {'kind':'capture-package-cd-mode','configPath':tail[1],'mode':mode,'value':value,'relay':relay,**({'wrapperPath':args[1],'stopFile':args[5],'nodePath':args[7]}if relay else{})}
def capture_publisher_mode(script,args):
 if len(args)<3 or args[1]!=script:return None
 tail=args[2:]
 if tail[0]in ['--native-verify','--native-write']:
  if len(tail)!=(2 if tail[0]=='--native-verify'else 3)or not all(v.startswith('/')and len(v)<=4096 for v in tail[1:]):return None
  return {'kind':'capture-package-publisher','mode':tail[0][2:],'input':tail[1],**({'authority':tail[2]}if len(tail)==3 else{})}
 if tail[0]not in ['desktop-app','host-app']or len(tail)%2!=1:return None
 options={}
 for i in range(1,len(tail),2):
  k,v=tail[i:i+2]
  if k not in ['--mode','--platform','--release-dir','--source','--version','--channel','--windows-signing-policy']or k in options:return None
  options[k]=v
 if options.get('--mode','deploy')not in ['deploy','publish','verify']or options.get('--platform')!='mac'or not options.get('--release-dir','').startswith('/')or not re.fullmatch('[a-f0-9]{40}',options.get('--source',''))or not re.fullmatch(r'\d+\.\d+\.\d+',options.get('--version',''))or options.get('--channel','stable')not in ['stable','canary']or options.get('--windows-signing-policy','signed')!='signed':return None
 return {'kind':'capture-package-publisher','mode':options.get('--mode','deploy'),'packageName':tail[0],'directory':options['--release-dir'],'source':options['--source'],'version':options['--version'],'channel':options.get('--channel','stable')}
def invocation_role(script,args):
 try:i=args.index(script)
 except ValueError:return None
 if script.endswith('/packages/pipeline-app/scripts/package-cd.cjs'):
  if capture_dependencies:
   capture=capture_package_mode(script,args)
   if capture:return capture
  finite=package_cd_finite(script,args)
  if finite and i==1:return finite
  if finite and i==8 and len(args)>=9 and args[1].endswith('/scripts/deploy/with-heavy-deploy-lease.js')and args[2:5]==['--label','package-cd-dispatch','--dispatch-stop-file']and args[5].startswith('/')and args[6]=='--'and args[7].startswith('/'):
   return {**finite,'kind':'package-cd-finite-relay','wrapperPath':args[1],'stopFile':args[5],'nodePath':args[7]}
 if i!=1:return None
 if capture_dependencies and script.endswith('/scripts/deploy/github-package-release.cjs'):return capture_publisher_mode(script,args)
 tail=args[i+1:]
 if script.endswith('/packages/pipeline-app/scripts/package-cd.cjs')and len(tail)==2 and tail[0]=='--config'and tail[1].startswith('/'):return {'kind':'package-cd-bootstrap','configPath':tail[1]}
 if script.endswith('/packages/pipeline-app/scripts/package-cd.cjs')and len(tail)==3 and tail[0]=='--config'and tail[1].startswith('/')and tail[2]=='--watch':return {'kind':'package-cd-installed-watch','configPath':tail[1]}
 if script.endswith('/scripts/deploy/pipeline-resource-inspector.cjs')and not tail:return {'kind':'resource-inspector'}
 if script.endswith('/scripts/deploy/pipeline-runner.cjs')and tail in [[],['listen-builds'],['watch']]:return {'kind':'pipeline-runner','mode':tail[0]if tail else'commands'}
 if script.endswith('/scripts/deploy/pipeline-private-proxy.cjs')and not tail:return {'kind':'pipeline-private-proxy'}
 if script.endswith('/scripts/deploy/pipeline-device-service.cjs')and not tail:return {'kind':'pipeline-device-service'}
 return None
def st(s):return [str(getattr(s,'st_'+k))for k in ['dev','ino','mode','uid','gid','nlink','size','mtime_ns','ctime_ns']]
def absent_legacy_registration(name,gui_visible):
 label=name[:-6];r=subprocess.run(['/bin/launchctl','print','gui/'+str(os.getuid())+'/'+label],capture_output=True,text=True,timeout=3)
 expected='Bad request.\nCould not find service "'+label+'" in domain for user gui: '+str(os.getuid())+'\n'
 return {'label':label,'registered':r.returncode==0,'guiDomainVisible':gui_visible,'missingServiceVerified':gui_visible and r.returncode==113 and r.stdout=='' and r.stderr==expected}
gui_visible=False
if capture_dependencies:
 gui=subprocess.run(['/bin/launchctl','print','gui/'+str(os.getuid())],capture_output=True,text=True,timeout=3)
 gui_visible=gui.returncode==0 and gui.stderr=='' and 0<len(gui.stdout)<1048576
for name in ['ai.aglit.pipeline.build.plist','ai.aglit.pipeline.commands.plist','ai.aglit.pipeline.inventory.plist','ai.aglit.pipeline.proxy.plist','ai.aglit.pipeline.resources.plist','ai.aglit.pipeline.service.plist','ai.aglit.package-cd.plist']:
 p=H/'Library/LaunchAgents'/name
 try:s=p.lstat()
 except FileNotFoundError:
  observation={'path':str(p),'absent':True}
  if capture_dependencies and name!='ai.aglit.package-cd.plist':observation['selectedRegistration']=absent_legacy_registration(name,gui_visible)
  rows.append(observation);continue
 assert p.resolve()==p and stat.S_ISREG(s.st_mode)and s.st_uid==os.getuid()and s.st_nlink==1 and not s.st_mode&0o022 and 0<s.st_size<=65536
 f=os.open(p,os.O_RDONLY|os.O_NOFOLLOW)
 try:
  b=os.read(f,65537);assert len(b)==s.st_size and st(os.fstat(f))==st(s)==st(p.lstat())
 finally:os.close(f)
 v=plistlib.loads(b);a=v.get('ProgramArguments',[]);assert isinstance(a,list)and len(a)<=64 and all(isinstance(x,str)and len(x)<=4096 for x in a);rows.append({'path':str(p),'sha256':hashlib.sha256(b).hexdigest(),'native':st(s)})
 selected=[x for x in a if selected_script(x)]
 if len(selected)!=1:unknown.append({'family':'configured-reader-source','reason':'Selected LaunchAgent entrypoint is unknown or ambiguous','controlPath':str(p)})
 else:
  role=invocation_role(selected[0],a);row={'source':selected[0],'selectedBy':str(p),'basename':Path(selected[0]).name,'invocationRole':role}
  if role and role['kind']=='pipeline-private-proxy':
   env=v.get('EnvironmentVariables',{});row['environmentSelectors']={k:env.get(k)for k in ['AGLIT_RELEASE_DIR','AGLIT_DEPLOY_WORK_DIR','AGLIT_PIPELINE_NATIVE_RECOVERY_SOURCE','AGLIT_REMOTE_ACCESS_SOURCE_DIST_DIR','AGLIT_REMOTE_ACCESS_DIST_DIR','AGLIT_PIPELINE_RUNNER_CONFIG']};assert all(x is None or isinstance(x,str)and len(x)<=4096 and not re.search(r'[\x00-\x1f\x7f]',x)for x in row['environmentSelectors'].values())
  if role and role['kind']in ['pipeline-runner','pipeline-private-proxy','pipeline-device-service']:
   label=v.get('Label');assert isinstance(label,str)and re.fullmatch(r'ai\.aglit\.pipeline\.(?:build|commands|inventory|proxy|service)',label)
   registeredJob=subprocess.run(['/bin/launchctl','print','gui/'+str(os.getuid())+'/'+label],capture_output=True,text=True,timeout=3);assert len(registeredJob.stdout)<262144
   state=re.search(r'^\s*state = ([a-zA-Z ]+)\s*$',registeredJob.stdout,re.M);pid=re.search(r'^\s*pid = (\d+)\s*$',registeredJob.stdout,re.M)
   row['selectedRegistration']={'label':label,'registered':registeredJob.returncode==0,'state':state.group(1).strip()if state else None,'pid':int(pid.group(1))if pid else None};rows.append({'path':str(p),'sha256':hashlib.sha256(b).hexdigest(),'selectedRegistration':row['selectedRegistration']})
  selectedScripts.append(row)
 values=[x.split('=',1)[1]for x in a if x.startswith('--config=')]
 if '--config'in a:
  assert a.count('--config')==1 and a.index('--config')+1<len(a);values.append(a[a.index('--config')+1])
 c=v.get('EnvironmentVariables',{}).get('AGLIT_PIPELINE_RUNNER_CONFIG')
 if c:values.append(c)
 if len(selected)==1 and len(set(values))==1:selectedScripts[-1]['configPath']=values[0]
 for c in values:
  assert isinstance(c,str)and c.startswith('/')and len(c)<=4096;configs.append({'path':c,'kind':'package-cd-config'if name=='ai.aglit.package-cd.plist'else'pipeline-config','selectedBy':str(p)})
libc=ctypes.CDLL(None,use_errno=True)
def native_args(pid):
 mib=(ctypes.c_int*3)(1,49,pid);size=ctypes.c_size_t(0)
 if libc.sysctl(mib,3,None,ctypes.byref(size),None,0)!=0:return None
 if not 4<size.value<1048576:return None
 buf=ctypes.create_string_buffer(size.value)
 if libc.sysctl(mib,3,buf,ctypes.byref(size),None,0)!=0:return None
 raw=buf.raw[:size.value];count=struct.unpack_from('i',raw)[0]
 if not 0<count<=4096:return None
 at=raw.find(b'\0',4)+1
 while at<len(raw)and raw[at]==0:at+=1
 args=[]
 for _ in range(count):
  end=raw.find(b'\0',at)
  if end<at:return None
  args.append(raw[at:end].decode('utf-8','strict'));at=end+1
 selectors=None
 if any(x.endswith('/scripts/deploy/pipeline-private-proxy.cjs')for x in args):
  # Decode only these reviewed nonsecret path selectors. Other environment
  # bytes are never decoded, retained, hashed or emitted.
  allowed=[b'AGLIT_RELEASE_DIR',b'AGLIT_DEPLOY_WORK_DIR',b'AGLIT_PIPELINE_NATIVE_RECOVERY_SOURCE',b'AGLIT_REMOTE_ACCESS_SOURCE_DIST_DIR',b'AGLIT_REMOTE_ACCESS_DIST_DIR',b'AGLIT_PIPELINE_RUNNER_CONFIG'];selectors={k.decode():None for k in allowed};seen=set()
  for field in raw[at:].split(b'\0'):
   for key in allowed:
    if field.startswith(key+b'='):
     assert key not in seen;seen.add(key);value=field[len(key)+1:].decode('utf-8','strict');assert len(value)<=4096 and not re.search(r'[\x00-\x1f\x7f]',value);selectors[key.decode()]=value
 presence=None
 if len(args)>8 and args[1].endswith('/scripts/deploy/with-heavy-deploy-lease.js')and any(x.endswith('/packages/pipeline-app/scripts/package-cd.cjs')for x in args):
  presence={'AGLIT_PACKAGE_OUTPUT_OPERATION':any(field.startswith(b'AGLIT_PACKAGE_OUTPUT_OPERATION=')for field in raw[at:].split(b'\0'))}
 return {'args':args,'selectors':selectors,'readerEnvironmentPresence':presence}
ps=subprocess.run(['/bin/ps','-axo','pid=,ppid=,command=','-ww'],capture_output=True,text=True,timeout=5);assert ps.returncode==0 and not ps.stderr and len(ps.stdout)<8*1024**2
for line in ps.stdout.splitlines():
 parts=line.strip().split(None,2)
 if len(parts)!=3:continue
 p,pp,a=parts
 if int(p)==os.getpid():continue
 if not any(Path(n).name in a for n in suffixes)and str(R)+'/'not in a:continue
 try:before=occurrence(int(p))
 except Exception:before=None
 inspected=native_args(int(p));argv=inspected['args']if inspected else None
 if argv is None:
  if any(Path(n).name in a for n in suffixes):unknown.append({'family':'native-selected-reader','reason':'Actual native argument vector unavailable for potential package reader','pid':int(p)})
  continue
 executable=Path(argv[0]).name
 # Relative entrypoints are joined only to the same occurrence's native cwd,
 # never to the inspection process or selected LaunchAgent's assumed cwd.
 if executable in ['node','node24','node26','python3','python','bash','zsh','sh']and len(argv)>1 and not argv[1].startswith('/')and any(argv[1].endswith(Path(n).name)for n in suffixes):
  def cwd():
   r=subprocess.run(['/usr/sbin/lsof','-n','-P','-a','-p',p,'-d','cwd','-Fn'],capture_output=True,text=True,timeout=3);assert r.returncode==0 and not r.stderr;ns=[x[1:]for x in r.stdout.splitlines()if x.startswith('n')];assert len(ns)==1 and ns[0].startswith('/');return ns[0]
  try:
   origin=cwd();resolved=str(Path(origin)/argv[1]);assert Path(resolved).resolve()==Path(resolved);assert cwd()==origin;argv=list(argv);argv[1]=resolved
  except Exception:
   unknown.append({'family':'native-selected-reader','reason':'Relative native entrypoint/cwd unavailable or changed','pid':int(p)});continue
 if executable not in ['node','node24','node26','python3','python','bash','zsh','sh']and not selected_script(argv[0]):continue
 entryargs=[]if any(v in ['-e','--eval','-p','--print','-c']for v in argv[1:2])else argv[1:]if executable in ['node','node24','node26','python3','python','bash','zsh','sh']else argv
 frozen=[v for v in entryargs if v.startswith(str(R)+'/')and re.search(r'\.(?:py|cjs|js|sh)$',v)]
 actual=[v for v in entryargs if selected_script(v)]
 if not frozen and not actual:continue
 try:after=occurrence(int(p));assert before==after and after['ppid']==int(pp)
 except Exception:
  unknown.append({'family':'native-selected-reader','reason':'Native script occurrence changed during argument inspection','pid':int(p)});continue
 for script in frozen:
  relative=Path(script).relative_to(R);assert len(relative.parts)>=2
  frozenScripts.append({'pid':int(p),'ppid':int(pp),'source':script,'directory':str(R/relative.parts[0]),'nativeOccurrence':after})
 hits=[n for n in suffixes if any(v.startswith('/')and v.endswith('/'+n)for v in entryargs)]
 if not hits:continue
 for suffix in hits:
  found=[v for v in entryargs if v.startswith('/')and v.endswith('/'+suffix)]
  if len(found)!=1:unknown.append({'family':'native-selected-reader','reason':'Actual current script path is ambiguous','pid':int(p)});continue
  script=found[0];name=Path(script).name
  if name=='package-cd.cjs':
   c=re.findall(r"--config(?:=|\s+)(/[^\s\"']+)",a)
   if len(c)>1:unknown.append({'family':'native-selected-config','reason':'Actual current config path is ambiguous','pid':int(p)})
   else:configs.append({'path':c[0]if c else str(H/'.aglit-ai/package-cd/config.json'),'kind':'package-cd-config','selectedBy':script,'pid':int(p)})
  role=invocation_role(script,argv)
  bound=[x.get('configPath')for x in selectedScripts if x['source']==script and x.get('configPath')];registrations=[x.get('selectedRegistration')for x in selectedScripts if x['source']==script and x.get('selectedRegistration')]
  scripts.append({'pid':int(p),'ppid':int(pp),'source':script,'basename':name,'invocationRole':role,'nativeScriptTokenIndex':argv.index(script),'nativeCommandSha256':hashlib.sha256(a.encode()).hexdigest(),'nativeArgvSha256':hashlib.sha256(json.dumps(inspected['args'],separators=(',',':'),ensure_ascii=False).encode()).hexdigest(),'nativeOccurrence':after,**({'selectedRegistration':registrations[0]}if len(registrations)==1 else{}),**({'environmentSelectors':inspected['selectors']}if inspected['selectors']is not None else{}),**({'readerEnvironmentPresence':inspected['readerEnvironmentPresence']}if inspected['readerEnvironmentPresence']is not None else{}),**({'configPath':bound[0]}if len(set(bound))==1 else{})})
rows.append({'path':str(H/'Library/LaunchAgents'),'selectedNativeInventory':{'completeAllUserPsEnumeration':True,'potentialScriptNames':sorted(set(Path(n).name for n in suffixes)),'relativeEntryResolution':'original-native-cwd','unknownNativeRows':sum(1 for r in unknown if r['family'].startswith('native-'))}})
print(json.dumps({'controls':rows,'configs':configs,'nativeReaderScripts':scripts,'selectedSourceScripts':selectedScripts,'nativeFrozenScripts':frozenScripts,'unknownReaders':unknown}))`;
 const r=spawnSync('/usr/bin/python3',['-c',script,home,artifactRoot,path.join(__dirname,'package-output-native-occurrence.py'),captureDependencies?'capture-dependencies':'ordinary'],{encoding:'utf8',timeout:10000,maxBuffer:1048576,stdio:['ignore','pipe','pipe']});
 need(!r.error&&!r.signal&&r.status===0&&!r.stderr,'Original configured/native selector discovery unavailable');return JSON.parse(r.stdout);
}
// Runtime health is written frequently. Fingerprint its complete typed input
// authority, while each read still validates the original key and DB identity.
function runtimeInputDigest(value){
 if(value===null)return null;const projected=projectKnownAuthority('runtime-generations',value);need(projected.complete,'Unknown runtime input authority');
 const row=g=>({id:g.id,status:g.status,...Object.fromEntries(['appPath','runtimeReleasePath','developmentEntryPath'].filter(k=>g[k]!==undefined&&g[k]!==null).map(k=>[k,g[k]]))});
 const semantic={activeGenerationId:value.activeGenerationId??null,rollbackGenerationId:value.rollbackGenerationId??null,sessionPins:value.sessionPins??{},generations:Object.values(value.generations).map(row).sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0),lastPromotedGeneration:value.lastPromotedGeneration?row(value.lastPromotedGeneration):null,references:projected.references};return hash(canonicalValue(semantic));
}
function runtimeStoredKey(directory,controls){
 const file=path.join(directory,'storage-v2.sqlite');files.canonical(file);
 const script=String.raw`import os,sys,sqlite3,json,urllib.parse,time,stat,hashlib
from pathlib import Path
p=Path(sys.argv[1]);deadline=time.monotonic()+3
try:s=p.lstat()
except FileNotFoundError:print(json.dumps({'absent':True}));raise SystemExit(0)
assert p.resolve()==p and stat.S_ISREG(s.st_mode)and s.st_uid==os.getuid()and s.st_nlink==1 and not s.st_mode&0o022
f=os.open(p,os.O_RDONLY|os.O_NOFOLLOW)
try:
 db=sqlite3.connect('file:'+urllib.parse.quote(str(p),safe='/')+'?mode=ro',uri=True,timeout=.25)
 try:
  db.execute('PRAGMA query_only=ON');db.execute('PRAGMA busy_timeout=250');db.set_progress_handler(lambda:1 if time.monotonic()>deadline else 0,1000);db.execute('BEGIN')
  migration=db.execute('SELECT legacy_mtime_ms,migrated_at FROM storage_migrations WHERE namespace=? LIMIT 1',('deploy',)).fetchone()
  if migration is None:
   # Namespaces migrate lazily. A canonical database with no deploy rows has
   # no durable deploy selector yet; legacy/fallback selectors remain projected.
   expected={'storage_entries':[('namespace','TEXT',1,1),('key','TEXT',1,2),('value','TEXT',0,0),('deleted','INTEGER',1,0),('updated_at','INTEGER',1,0)],'storage_migrations':[('namespace','TEXT',0,1),('legacy_mtime_ms','INTEGER',1,0),('migrated_at','INTEGER',1,0)]}
   for table,columns in expected.items():
    assert db.execute('SELECT type FROM sqlite_master WHERE name=?',(table,)).fetchone()==('table',),'Canonical runtime storage table required'
    assert [(r[1],r[2],r[3],r[5])for r in db.execute('PRAGMA table_info('+table+')')]==columns,'Canonical runtime storage schema required'
   assert db.execute('SELECT 1 FROM storage_entries WHERE namespace=? LIMIT 1',('deploy',)).fetchone()is None,'Unmigrated deploy entries remain ambiguous'
  else:assert all(isinstance(x,int)and x>=0 for x in migration),'Original deploy namespace migration is not committed'
  length=db.execute('SELECT length(value) FROM storage_entries WHERE namespace=? AND key=? AND deleted=0 LIMIT 1',('deploy','runtime-generations')).fetchone();assert length is None or isinstance(length[0],int)and 0<=length[0]<=1048576
  row=db.execute('SELECT value FROM storage_entries WHERE namespace=? AND key=? AND deleted=0 LIMIT 1',('deploy','runtime-generations')).fetchone()if length else None
  value=None
  if row:
   assert isinstance(row[0],str)and len(row[0].encode())<=1048576;value=json.loads(row[0]);assert isinstance(value,dict)
  db.execute('ROLLBACK')
 finally:db.close()
 after=p.lstat();held=os.fstat(f);assert(s.st_dev,s.st_ino,s.st_uid,s.st_mode)==(after.st_dev,after.st_ino,after.st_uid,after.st_mode)==(held.st_dev,held.st_ino,held.st_uid,held.st_mode)
 print(json.dumps({'value':value,'selectedValueSha256':hashlib.sha256(row[0].encode()).hexdigest()if row else None,'namespaceMigration':list(migration)if migration else None,'namespaceKnownEmpty':migration is None,'native':[str(s.st_dev),str(s.st_ino),str(s.st_uid),str(s.st_mode),str(s.st_birthtime)]}))
finally:os.close(f)`;
 const r=spawnSync('/usr/bin/python3',['-c',script,file],{encoding:'utf8',timeout:5000,maxBuffer:2*1024**2,stdio:['ignore','pipe','pipe']});need(!r.error&&!r.signal&&r.status===0&&!r.stderr,'Exact read-only durable runtime key unavailable');const v=JSON.parse(r.stdout);controls.push({path:file,selectedNamespace:'deploy',selectedKey:'runtime-generations',...Object.fromEntries(Object.entries(v).filter(([k])=>!['value','selectedValueSha256'].includes(k))),selectedInputAuthoritySha256:runtimeInputDigest(v.value||null)});return v.value||null;
}
function validRevision(v){return Number.isSafeInteger(v?.revision)&&v.revision>=0?v.revision:0;}
function selectDurableRuntimeState(stored,fallback){need((stored===null||object(stored))&&(fallback===null||object(fallback)),'Original runtime selector objects required');return stored&&fallback&&validRevision(fallback)>validRevision(stored)?fallback:stored||fallback;}
// The frozen collector's own pure parsers/schemas define its typed projection.
// Legacy executable reader compatibility is checked separately, by actual role.
const HOST_ADMISSION_FILES=Object.freeze(["scripts/deploy/pipeline-host-producer-admission.cjs", "scripts/deploy/pipeline-host-producer-admission.schema.json", "scripts/deploy/pipeline-host-producer-recipe.schema.json", "scripts/deploy/pipeline-host-recipe-policy-index.schema.json"]);
function storedHostAdmissions(config,control,controls,references,unknownReaders,queue,contracts,readerSourceRoots=[]){
 try{
  for(const relative of HOST_ADMISSION_FILES)inputSourceContract(relative,controls,contracts);
  const revoked=config.revokedHostProducerRecipeDigests??[];need(Array.isArray(revoked)&&revoked.length<=100&&new Set(revoked).size===revoked.length&&revoked.every(v=>SHA.test(v)),'Unknown configured Host recipe revocations');controls.push({path:control.path,selectedHostRecipeRevocations:revoked.slice().sort()});
  const root=path.join(exactPath(config.stateDirectory),'host-producer-admissions'),checks=[];let records=0;const seenDigests=new Set(),refKeys=new Set(),pendingKeys=new Set();
  const directory=(p,maximum,optional=false)=>{files.canonical(p);let before;try{before=fs.lstatSync(p,{bigint:true});}catch(error){if(optional&&error.code==='ENOENT'){controls.push({path:p,absentDirectory:true});return null;}throw error;}need(before.isDirectory()&&before.uid===BigInt(process.getuid())&&!(before.mode&0o077n),'Private original Host admission catalog required');const fd=fs.openSync(p,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_DIRECTORY);try{need(equal(stamp(before),stamp(fs.fstatSync(fd,{bigint:true}))),'Host catalog changed opening');const names=fs.readdirSync(p).sort();need(names.length<=maximum&&equal(stamp(before),stamp(fs.fstatSync(fd,{bigint:true})))&&equal(stamp(before),stamp(fs.lstatSync(p,{bigint:true}))),'Bounded stable Host admission catalog required');controls.push({path:p,hostAdmissionCatalogEntries:names,native:stamp(before)});checks.push(()=>need(equal(stamp(before),stamp(fs.lstatSync(p,{bigint:true})))&&equal(names,fs.readdirSync(p).sort()),'Host admission catalog changed during projection'));return names;}finally{fs.closeSync(fd);}};
  const names=directory(root,260,true);if(names===null)return;need(!names.includes('.admission-lock'),'Host admission observer currently owns catalog');const legacy=names.filter(n=>/^[a-f0-9]{64}\.json$/.test(n));need(legacy.length<=256&&names.every(n=>legacy.includes(n)||['records-v2','recipe-policy-v2.json'].includes(n)),'Ambiguous Host admission namespace');
  const readRecord=file=>{need(++records<=1024,'Bounded reusable Host admission records required');const c=readControl(file,controls,{maximum:65536});need(c.control.native[3]===String(process.getuid())&&!(BigInt(c.control.native[2])&0o077n),'Private original Host admission record required');const digest=path.basename(file,'.json');need(!seenDigests.has(digest),'Duplicate legacy/sharded Host admission protected');seenDigests.add(digest);const p=projectKnownAuthority('stored-host-producer-admission',c.value,{...c.control,revokedRecipeDigests:revoked});references.push(...p.references.filter(r=>{const key=JSON.stringify([r.referenceKind,r.exactPath,r.inputName,r.inputSha256]);if(refKeys.has(key))return false;refKeys.add(key);return true;}));unknownReaders.push(...p.unknownReaders);for(const d of p.discover){const key=JSON.stringify([d.path,d.inputName,d.expectedSha256]);if(!pendingKeys.has(key)){pendingKeys.add(key);queue.push(d);}}};
  for(const n of legacy)readRecord(path.join(root,n));
  const index=readControl(path.join(root,'recipe-policy-v2.json'),controls,{optional:true,maximum:2*1024**2});if(index){need(index.control.native[3]===String(process.getuid())&&!(BigInt(index.control.native[2])&0o077n),'Private original Host policy index required');const v=index.value;strictKeys(v,['kind','legacyCount','legacyNamesSha256','policies']);need(v.kind==='aglit-pipeline-host-recipe-policy-index-v1'&&v.legacyCount===legacy.length&&v.legacyNamesSha256===hash(canonicalValue(legacy))&&Array.isArray(v.policies)&&v.policies.length<=256,'Original Host policy index/catalog binding differs');const ids=new Set(),api=require('./pipeline-host-producer-admission.cjs');for(const item of v.policies){strictKeys(item,['recipe','recipeSha256']);const recipe=api.parseRecipe(item.recipe);need(!ids.has(recipe.recipeId)&&item.recipeSha256===hash(canonicalValue(recipe)),'Original Host policy high-water differs');ids.add(recipe.recipeId);}}
  const modern=path.join(root,'records-v2'),shards=directory(modern,256,true);if(shards){need(index!==null,'Unindexed modern Host admissions require original reconciliation');for(const shard of shards){need(/^[a-f0-9]{2}$/.test(shard),'Unknown Host admission shard');const dir=path.join(modern,shard),entries=directory(dir,1024);for(const n of entries){need(new RegExp('^'+shard+'[a-f0-9]{62}\\.json$').test(n),'Unknown sharded Host admission filename');readRecord(path.join(dir,n));}}}
  for(const check of checks)check();controls.push({path:root,reusableHostAdmissionRecords:records,declaredInputs:refKeys.size});if(refKeys.size)unknown(unknownReaders,'unregistered-host-native-base-reader','Reusable Host admission inputs lack original output read admission before payload reads and through reference publication',control);
 }catch(error){unknown(unknownReaders,'reusable-host-admission-catalog',String(error.message).slice(0,300),control);}
}
const PIPELINE_JOB_ID=/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const PIPELINE_STATES=Object.freeze(['queued','dispatching','running','uncertain','succeeded','failed','cancelled']);
const PIPELINE_ACTIONS=Object.freeze(['build','canary','promote','inventory','sanity','maintenance','permission-reset','rollback','resource-release','cancel','reconcile']);
const PIPELINE_RESOURCES=Object.freeze(['public-worker','testflight','google-play','website','web-app','model-proxy','customer-download-mac','customer-download-win']);
const PIPELINE_EDGES=Object.freeze(['active','queued','current','latest','release','baseline','resume','archive-owner','reconciliation']);
const compareText=(a,b)=>a<b?-1:a>b?1:0;
function parsePipelineInputs(value){
 strictKeys(value,['kind','version','complete','namespaceRevision','jobs','references'],['reason']);need(value.kind==='aglit-pipeline-retention-inputs-v1'&&value.version===1&&typeof value.complete==='boolean'&&SHA.test(value.namespaceRevision)&&Array.isArray(value.jobs)&&value.jobs.length<=1024&&Array.isArray(value.references)&&value.references.length<=4096,'Unknown complete Pipeline input graph');
 if(!value.complete)need(['row-bound','reference-bound','schema','missing-reference'].includes(value.reason)&&value.jobs.length===0&&value.references.length===0,'Unknown incomplete Pipeline graph');else need(value.reason===undefined,'Unexpected successful Pipeline graph reason');
 const ids=new Set();for(const j of value.jobs){strictKeys(j,['id','state','action','updatedAt'],['sha','resourceId']);need(PIPELINE_JOB_ID.test(j.id)&&!ids.has(j.id)&&PIPELINE_STATES.includes(j.state)&&PIPELINE_ACTIONS.includes(j.action)&&Number.isSafeInteger(j.updatedAt)&&j.updatedAt>=0&&(j.sha===undefined||SOURCE.test(j.sha))&&(j.resourceId===undefined||PIPELINE_RESOURCES.includes(j.resourceId)),'Unknown selected Pipeline job');ids.add(j.id);}
 const jobs=value.jobs.map(j=>({id:j.id,state:j.state,action:j.action,...(j.sha===undefined?{}:{sha:j.sha}),...(j.resourceId===undefined?{}:{resourceId:j.resourceId})})).sort((a,b)=>compareText(a.id,b.id));const edges=new Set(),references=value.references.map(r=>{strictKeys(r,['jobId','referenceKind','referenceJobId']);need(ids.has(r.jobId)&&ids.has(r.referenceJobId)&&PIPELINE_EDGES.includes(r.referenceKind),'Unknown Pipeline input edge');const key=[r.jobId,r.referenceKind,r.referenceJobId].join('\0');need(!edges.has(key),'Duplicate Pipeline input edge');edges.add(key);return {jobId:r.jobId,referenceKind:r.referenceKind,referenceJobId:r.referenceJobId};}).sort((a,b)=>compareText([a.jobId,a.referenceKind,a.referenceJobId].join('\0'),[b.jobId,b.referenceKind,b.referenceJobId].join('\0')));
 const semantic={kind:value.kind,version:1,complete:value.complete,jobs,references,...(value.complete?{}:{reason:value.reason})};need(hash(JSON.stringify(semantic))===value.namespaceRevision,'Pipeline input graph semantic revision differs');return {...value,jobs:value.jobs.slice().sort((a,b)=>compareText(a.id,b.id)),references,semantic};
}
function unconfiguredCapturePipeline(config,control,controls,context){
 const admitted=captureDependencyContexts.get(context?.allocation),component=context?.component;
 if(!admitted||component?.kind!=='package-cd-capture-generated-dependencies'||!captureDependencyComponent(context.allocation,component)||!object(config)||Object.keys(config).sort().join(',')!=='artifactDirectory,operatorConfigRoot,repo,stateDirectory')return false;
 const home=exactPath(context.home),selected=context.selectedReaders,launch=path.join(home,'Library/LaunchAgents'),original=admitted.admissionControls.find(c=>c.path===control.path&&c.sha256);
 need(control.path===admitted.pipelinePath&&control.path===path.join(home,'.aglit-ai/pipeline/config.json')&&original&&equal(original,control)&&Array.isArray(control.native)&&control.native.length===10&&BigInt(control.native[3])===BigInt(process.getuid())&&!(BigInt(control.native[2])&0o077n),'Original private capacity-only Pipeline configuration required');
 need(config.stateDirectory===path.join(home,'.aglit-ai/pipeline')&&config.artifactDirectory===context.allocation.artifactRoot&&Object.values(config).every(p=>!overlaps(exactPath(p),component.path)),'Capacity-only Pipeline namespace differs from original capture');
 need(selected&&['controls','unknownReaders','nativeReaderScripts','selectedSourceScripts','nativeFrozenScripts'].every(key=>Array.isArray(selected[key]))&&selected.unknownReaders.length===0,'Complete original Pipeline reader inventory required');
 const names=['pipeline-runner.cjs','pipeline-private-proxy.cjs','pipeline-device-service.cjs','pipeline-resource-inspector.cjs','pipeline-artifacts.cjs','pipeline-customer-download-release.cjs','pipeline-resource-release.cjs','pipeline-resource-recovery.cjs','pipeline-release-archive-copy.cjs'];
 const inventories=selected.controls.filter(c=>c.path===launch&&c.selectedNativeInventory),inventory=inventories[0]?.selectedNativeInventory;
 need(inventories.length===1&&inventory.completeAllUserPsEnumeration===true&&inventory.relativeEntryResolution==='original-native-cwd'&&inventory.unknownNativeRows===0&&Array.isArray(inventory.potentialScriptNames)&&names.every(name=>inventory.potentialScriptNames.includes(name)),'Complete native legacy Pipeline inventory required');
 need([...selected.nativeReaderScripts,...selected.selectedSourceScripts,...selected.nativeFrozenScripts].every(row=>row&&typeof row.source==='string'&&!names.some(name=>row.source.endsWith('/scripts/deploy/'+name))),'Selected legacy Pipeline reader remains protected');
 const plists=['build','commands','inventory','proxy','resources','service'].map(role=>path.join(launch,'ai.aglit.pipeline.'+role+'.plist'));
 for(const p of plists){const rows=selected.controls.filter(c=>c.path===p&&c.absent===true),registration=rows[0]?.selectedRegistration;need(rows.length===1&&registration&&Object.keys(registration).sort().join(',')==='guiDomainVisible,label,missingServiceVerified,registered'&&registration.label===path.basename(p,'.plist')&&registration.registered===false&&registration.guiDomainVisible===true&&registration.missingServiceVerified===true,'Original legacy Pipeline registration absence required');}
 for(const p of [path.join(config.artifactDirectory,'jobs'),...['authority.json','installation.json','endpoint.json'].map(name=>path.join(config.stateDirectory,'device-service',name)),...plists]){files.canonical(p);try{fs.lstatSync(p);throw Error('Local legacy Pipeline authority or job namespace exists');}catch(error){need(error.code==='ENOENT','Local legacy Pipeline authority or job namespace remains unknown');}controls.push({path:p,absent:true});}
 const current=readControl(control.path,controls);need(equal(current.control,control)&&equal(current.value,config),'Capacity-only Pipeline configuration changed during observation');
 controls.push({path:control.path,unconfiguredOriginalLocalPipelineNamespace:true,configurationSha256:control.sha256,componentKind:component.kind,componentPath:component.path,remotePipelineGraph:'unobserved',localJobsNamespaceAbsent:true,registeredLegacyServicesAbsent:true});return true;
}
function pipelineInputGraph(config,control,controls,unknownReaders,localContext){
 try{
  const markerPath=path.join(exactPath(config.stateDirectory),'device-service/authority.json'),marker=readControl(markerPath,controls,{optional:true,json:false,maximum:65536}),endpoint=require('./pipeline-runner-endpoint.cjs').pipelineRunnerEndpoint(config),markerAfter=readControl(markerPath,[],{optional:true,json:false,maximum:65536});need(equal(marker?.control??null,markerAfter?.control??null)&&endpoint===require('./pipeline-runner-endpoint.cjs').pipelineRunnerEndpoint(config)&&typeof endpoint==='string'&&endpoint.startsWith('https://'),'Canonical protected Pipeline endpoint changed');controls.push({path:control.path,selectedPipelineEndpoint:endpoint,privateAuthorityPresent:Boolean(marker)});
  if(marker&&process.platform==='darwin'){
   need(localContext&&localContext.home&&localContext.device,'Original local Pipeline allocation/device context required');
   const r=spawnSync(process.execPath,['--no-warnings',path.join(__dirname,'package-output-local-pipeline-inputs.cjs')],{input:JSON.stringify({configurationPath:control.path,home:localContext.home,device:localContext.device}),encoding:'utf8',timeout:21000,maxBuffer:16*1024**2+65536,stdio:['pipe','pipe','pipe']});
   need(!r.error&&!r.signal&&r.status===0&&!r.stderr,'Original local readonly Pipeline input authority unavailable; preserve output');
   const observed=JSON.parse(r.stdout);strictKeys(observed,['kind','version','sourceKind','graph','binding']);need(observed.kind==='aglit-original-local-pipeline-inputs-v1'&&observed.version===1&&observed.sourceKind==='original-local-sqlite','Unknown local Pipeline input source');
   const binding=observed.binding;strictKeys(binding,['configurationPath','deviceId','physicalHost','uid','hardwareUuid','authorityEpoch','owner','entrypoint','entrypointSha256','installedSource','engineRoot','engineSource','engineSha256','publicIdentitySha256','database','databaseIdentity','controls','configuredDeviceIdsSha256','queryCount','queryFootprintSha256','namedAndHeldDatabaseVerified','queryOnly','networkHandlerAdopted']);
   need(binding.configurationPath===control.path&&binding.uid===localContext.device.uid&&binding.hardwareUuid===localContext.device.hardwareUuid.toUpperCase()&&/^[a-f0-9]{16}$/.test(binding.deviceId)&&UUID.test(binding.authorityEpoch)&&SOURCE.test(binding.engineSource)&&SOURCE.test(binding.installedSource)&&[binding.entrypointSha256,binding.engineSha256,binding.publicIdentitySha256,binding.configuredDeviceIdsSha256,binding.queryFootprintSha256].every(v=>SHA.test(v))&&binding.database===path.join(config.stateDirectory,'device-service/transfers',binding.authorityEpoch,'controller.sqlite')&&binding.namedAndHeldDatabaseVerified===true&&binding.queryOnly===true&&binding.networkHandlerAdopted===false&&Number.isSafeInteger(binding.queryCount)&&binding.queryCount>0&&binding.queryCount<=8192,'Original local Pipeline input binding differs');
   strictKeys(binding.owner,['pid','ppid','pgid','uid','startSeconds','startMicroseconds']);need(binding.owner.uid===binding.uid&&['pid','ppid','pgid','uid'].every(key=>Number.isSafeInteger(binding.owner[key]))&&binding.owner.pid>1&&binding.owner.ppid>=0&&binding.owner.pgid>0&&/^[1-9]\d{0,19}$/.test(binding.owner.startSeconds)&&/^\d{1,6}$/.test(binding.owner.startMicroseconds)&&Number(binding.owner.startMicroseconds)<1000000,'Original local Pipeline native owner binding differs');
   strictKeys(binding.databaseIdentity,['dev','ino','mode','uid','gid','nlink','birthtimeNs']);need(Object.values(binding.databaseIdentity).every(v=>typeof v==='string'&&/^\d+$/.test(v))&&binding.databaseIdentity.uid===String(binding.uid)&&binding.databaseIdentity.nlink==='1','Original local Pipeline namespace binding differs');
   need(binding.physicalHost===config.devices?.[binding.deviceId]?.physicalHost&&typeof binding.entrypoint==='string'&&binding.entrypoint.endsWith('/scripts/deploy/pipeline-device-service.cjs'),'Original local Pipeline selected host/source differs');const expectedControls=new Set([control.path,markerPath,path.join(config.stateDirectory,'device-service/endpoint.json'),path.join(config.stateDirectory,'device-service/installation.json'),exactPath(binding.entrypoint),path.join(exactPath(localContext.home),'Library/LaunchAgents/ai.aglit.pipeline.service.plist'),path.join(config.stateDirectory,'device-service/engines',binding.engineSource+'.cjs'),path.join(exactPath(binding.engineRoot),'packages/pipeline-app/data/managed-device-registry.json')]);need(Array.isArray(binding.controls)&&binding.controls.length===8&&expectedControls.size===8,'Original local Pipeline controls required');const names=new Set();for(const item of binding.controls){strictKeys(item,['path','sha256']);need(typeof item.path==='string'&&expectedControls.has(item.path)&&!names.has(item.path)&&SHA.test(item.sha256),'Original local Pipeline control schema differs');names.add(item.path);}for(const item of binding.controls){const current=readControl(exactPath(item.path),controls,{json:false,maximum:4*1024**2});need(current&&current.control.sha256===item.sha256,'Original local Pipeline authority changed after read');}
   need(names.has(markerPath)&&names.has(path.join(config.stateDirectory,'device-service/endpoint.json'))&&names.has(control.path)&&names.has(binding.entrypoint),'Original local Pipeline control scope differs');
   const graph=parsePipelineInputs(observed.graph);controls.push({path:control.path,selectedPipelineInputSourceKind:observed.sourceKind,originalLocalPipelineBinding:binding,selectedPipelineInputsRevision:graph.namespaceRevision,selectedPipelineInputs:graph.semantic});need(graph.complete,'Original local Pipeline input graph incomplete: '+graph.reason);return graph;
  }
  const token=readControl(exactPath(config.buildCredentialPath),controls,{json:false,maximum:16384}),ingress=readControl(exactPath(config.ingressCredentialPath),controls,{json:false,maximum:16384});const auth=token.source.trim(),gate=ingress.source.trim();need(auth.length>0&&gate.length>0&&!/[\x00-\x20\x7f]/.test(auth+gate),'Protected original Pipeline credentials required');
  const script=String.raw`const fs=require('node:fs');(async()=>{const v=JSON.parse(fs.readFileSync(0,'utf8'));const r=await fetch(v.endpoint,{method:'POST',headers:{Authorization:'Bearer '+v.auth,'x-aglit-pipeline-ingress':v.gate,'Content-Type':'application/json'},body:JSON.stringify({action:'retention-inputs'}),signal:AbortSignal.timeout(20000)});if(!r.ok)throw Error('Readonly Pipeline input graph unavailable HTTP'+r.status);let size=0,parts=[];for await(const b of r.body){size+=b.length;if(size>16*1024**2)throw Error('Readonly Pipeline input graph byte bound');parts.push(b)}process.stdout.write(Buffer.concat(parts));})().catch(e=>{console.error(e.message);process.exitCode=1;});`;
  const r=spawnSync(process.execPath,['-e',script],{input:JSON.stringify({endpoint,auth,gate}),encoding:'utf8',timeout:21000,maxBuffer:16*1024**2+65536,stdio:['pipe','pipe','pipe']});need(!r.error&&!r.signal&&r.status===0&&!r.stderr,'Authoritative current/queued Pipeline input graph unavailable; preserve output until readonly retention-inputs backend is adopted');const graph=parsePipelineInputs(JSON.parse(r.stdout));controls.push({path:control.path,selectedPipelineInputsRevision:graph.namespaceRevision,selectedPipelineInputs:graph.semantic});need(graph.complete,'Authoritative Pipeline input graph incomplete: '+graph.reason);return graph;
 }catch(error){unknown(unknownReaders,'pipeline-current-and-queued-inputs',String(error.message).slice(0,300),control);return null;}
}
function pipelinePlanningAppScope(job,config,control,controls,references,context){
 // This contract is intentionally component-specific. It does not declare an
 // unfinished publisher closed. Archives require their separately certified role.
 if(!context?.allocation||!(finiteInputComponent(context.allocation,context.component)||packageArchiveComponent(context.allocation,context.component)))return false;
 const mode=['build','resource-release'].includes(job.action)?'listen-builds':['canary','promote','reconcile'].includes(job.action)?'commands':null;
 if(!mode||job.resourceId!==undefined&&!PIPELINE_RESOURCES.includes(job.resourceId))return false;
 const qualified=controls.find(c=>c.verifiedFiniteReaderRole==='pipeline-runner'&&c.mode===mode&&c.entrypointSha256==='d7a753b9e949522b55764968e0da819f47d467757247bb641ebcfacbd339f270'&&c.configurationPath===control.path&&c.configurationSha256===control.sha256&&c.candidateInputScopeDisjoint===true&&(!packageArchiveComponent(context.allocation,context.component)||c.archiveCandidateOnly===true&&c.archiveInputScope==='canonical-and-explicit-inputs-v1'));
 if(!qualified)return false;
 // The reviewed e4 fresh workers hard-set build outputs/work-dir to their
 // canonical lane; resource resume resolves its typed graph owner in jobs.
 // Generic reconcile only observes metadata/remote inventory. Rollback is
 // deliberately absent from this action table.
 const {artifactRoot}=require('./pipeline-build-workspace.cjs'),pool=artifactRoot(config),state=exactPath(config.stateDirectory),scopes=[...finitePipelineScopes(config,context.home,sourceRoot(qualified.path)),path.join(pool,'cache')];
 if(config.operatorConfigRoot!==undefined)scopes.push(exactPath(config.operatorConfigRoot));
 admitFiniteScopeRoutes(scopes,controls);const disjoint=fixedScope(scopes,context.component,{...control,authorityKind:'verified-pipeline-action-input-envelope'},references);
 controls.push({path:control.path,pipelineActionScope:{jobId:job.id,action:job.action,resourceId:job.resourceId??null,sourceSha:job.sha??null,sourceEntrypointSha256:qualified.entrypointSha256,sourceClosureSha256:qualified.sourceClosureSha256,expandedAppOnly:!controllerSourceContexts.has(context.allocation)&&!packageArchiveComponent(context.allocation,context.component),...(controllerSourceContexts.has(context.allocation)?{controllerSourceOnly:true}:{}),...(packageArchiveComponent(context.allocation,context.component)?{archiveOnly:true,explicitDeltaInputsStillRequired:true}:{}),custodyClosureClaim:false,candidateInputScopeDisjoint:disjoint}});
 return disjoint;
}

function pipelineJobs(config,control,controls,references,unknownReaders,readerRoots=new Set(),localContext){
 const {artifactRoot,buildWorkspace}=require('./pipeline-build-workspace.cjs'),root=artifactRoot(config),jobs=path.join(root,'jobs');files.canonical(jobs);
 if(control.absentConfiguration===true&&!fs.existsSync(jobs)){controls.push({path:jobs,absentUnconfiguredNamespace:true});return;}
 const graph=unconfiguredCapturePipeline(config,control,controls,localContext)?null:pipelineInputGraph(config,control,controls,unknownReaders,localContext),selected=graph?new Map(graph.jobs.map(j=>[j.id,j])):null;
 // A removed namespace still has a real selected/queued graph. Keep the same
 // per-job planning policy, candidate receipts and use markers below.
 const jobsPresent=fs.existsSync(jobs);if(jobsPresent)files.directory(jobs);
 const names=jobsPresent?fs.readdirSync(jobs).sort():[];need(names.length<=2048,'Bounded Pipeline job projection required');controls.push(jobsPresent?{path:jobs,selectedEntries:names}:{path:jobs,absentDirectory:true});let latest=null;const remaining=new Set(selected?.keys()||[]);
 for(const id of names){
  need(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id)&&id!=='.'&&id!=='..','Unknown Pipeline job namespace');const workspace=buildWorkspace(config,id);files.directory(workspace.root);const selectedJob=selected?.get(id),selectedNode=Boolean(selectedJob),current=selectedNode&&['queued','dispatching','running','uncertain'].includes(selectedJob.state);remaining.delete(id);const scoped=current&&pipelinePlanningAppScope(selectedJob,config,control,controls,references,localContext);
  const readJobControl=(filename,options)=>{try{return readControl(filename,controls,options);}catch(error){need(!controls.budget||Date.now()<controls.budget.deadline&&controls.length<controls.budget.maximumControls&&controls.budget.bytes<=controls.budget.maximumBytes,'Reference control inspection bound reached');if(current)unknown(unknownReaders,'pipeline-selected-job-control',String(error.message).slice(0,200),{path:filename,sha256:'0'.repeat(64)});let native=null;try{native=stamp(fs.lstatSync(filename,{bigint:true}));}catch{}controls.push({path:filename,historicalControlUnparsed:true,native});return null;}};
  if(selectedNode)ref(references,{...control,authorityKind:'pipeline-input-graph'},'selected-pipeline-output-scope',workspace.outputs,{jobId:id,...(selectedJob.sha?{sourceSha:selectedJob.sha}:{})});
  const protectPlan=(v,c)=>{if(v.hostOutputPlan!==undefined){const p=v.hostOutputPlan;if(object(p)&&Array.isArray(p.paths)&&p.paths.length<=8)for(const input of p.paths)try{ref(references,{...c,authorityKind:'pipeline-job'},'declared-pipeline-host-output',input,SOURCE.test(p.source||'')?{sourceSha:p.source}:{});}catch{}strictKeys(p,['version','jobId','source','sourceRoot','createdAt','paths']);exactPath(p.sourceRoot);need(p.version===1&&p.jobId===id&&p.source===v.source&&SOURCE.test(p.source)&&Array.isArray(p.paths)&&equal(p.paths,[path.join(p.sourceRoot,'packages/host-app/.build/customer-controller-'+id),path.join(p.sourceRoot,'release/customer-'+id)]),'Unknown original host output scope');}};
  const entry=readJobControl(workspace.manifest,{optional:true,maximum:65536});if(!entry){
   const resource=readJobControl(path.join(workspace.root,'resource-lifecycle.json'),{optional:true,maximum:262144});if(!resource){if(current&&!scoped)unknown(unknownReaders,'pipeline-selected-job','Selected job lacks original build or resource manifest',{path:workspace.manifest,sha256:'0'.repeat(64)});continue;}
   const p=projectKnownAuthority('pipeline-resource-lifecycle',resource.value,{...resource.control,jobId:id,outputs:workspace.outputs,currentResourceSelected:selectedNode,authoritativeUnselected:graph!==null&&!selectedNode});
   if(selectedNode){need(!selectedJob.sha||resource.value.source===selectedJob.sha,'Selected Pipeline resource source differs');need(!selectedJob.resourceId||resource.value.resourceId===selectedJob.resourceId,'Selected Pipeline resource kind differs');}
   references.push(...p.references);if(current)unknownReaders.push(...p.unknownReaders.filter(u=>!scoped||u.family!=='unresolved-resource-producer'));if(current&&scoped&&!resource.value.finished)controls.push({path:resource.control.path,unresolvedResourceCustodyPreserved:true,...(localContext?.allocation&&controllerSourceContexts.has(localContext.allocation)?{controllerSourceCandidateDisjoint:true}:{expandedAppCandidateDisjoint:true}),producerClosedClaim:false});if(current&&typeof resource.value.sourceRoot==='string'){ref(references,{...resource.control,authorityKind:'pipeline-resource-material-source'},'selected-resource-material-source',resource.value.sourceRoot,{jobId:id,sourceSha:resource.value.source});controls.push({path:resource.value.sourceRoot,resourceMaterialSource:true,jobId:id,futureExecutionRequiresSelectedActionPolicy:true});}for(const d of p.discover){const c=readControl(d.path,controls,{optional:true,maximum:4*1024**2});if(c){const q=projectKnownAuthority(d.kind,c.value,{...c.control,...d});references.push(...q.references);if(current)unknownReaders.push(...q.unknownReaders);}else{controls.push({path:d.path,resourceIntentAbsent:true,currentResourceSelected:d.currentResourceSelected});if(current&&['customer-download-mac','customer-download-win'].includes(resource.value.resourceId))unknown(unknownReaders,'selected-customer-download-intent','Selected publication has no original retained input intent',resource.control);}}continue;
  }
  const v=entry.value;try{protectPlan(v,entry.control);}catch(error){if(current)unknown(unknownReaders,'pipeline-selected-host-output-plan',String(error.message).slice(0,200),entry.control);}let valid=true;
  try{strictKeys(v,['version','jobId','source','state','buildMode','outputs','createdAt','ownerPid','children','finished'],['retainedCandidate','admittedAt','receiptDigest','hostOutputPlan','hostOwnedOutputs','hostOutputsClosedAt','emergencyBuildCapacityOverride']);need(v.version===2&&v.jobId===id&&v.outputs===workspace.outputs&&SOURCE.test(v.source||'')&&['preparing','admitted','failed'].includes(v.state)&&typeof v.finished==='boolean'&&Number.isSafeInteger(v.ownerPid)&&v.ownerPid>0&&Array.isArray(v.children)&&v.children.every(p=>Number.isSafeInteger(p)&&p>0),'Unknown original job schema');}catch{valid=false;if(current)unknown(unknownReaders,'pipeline-selected-job','Selected original build input schema is unknown',entry.control);}
  if(selectedNode){need(!selectedJob.sha||v.source===selectedJob.sha,'Selected Pipeline build source differs');ref(references,{...entry.control,authorityKind:'pipeline-job'},'selected-pipeline-output',workspace.outputs,{sourceSha:v.source});if(current&&valid&&!v.finished&&!scoped)unknown(unknownReaders,'active-legacy-pipeline-job','Selected unresolved Pipeline job requires its original bounded reader contract',entry.control);}
  if(valid&&v.state==='admitted'&&Number.isSafeInteger(v.admittedAt)&&(!latest||latest.value.admittedAt<v.admittedAt))latest=entry;
 }
 for(const id of remaining){const row=selected.get(id),workspace=buildWorkspace(config,id);if(['queued','dispatching','running','uncertain'].includes(row.state)){if(!pipelinePlanningAppScope(row,config,control,controls,references,localContext))unknown(unknownReaders,'queued-pipeline-reader-contract','Authoritative unmaterialized pending reader requires a verified source-bound local planning contract',{path:workspace.manifest,sha256:'0'.repeat(64)});}else for(const exact of [workspace.outputs,path.join(root,'candidates',id,'payload')])ref(references,{...control,authorityKind:'pipeline-input-graph'},'selected-terminal-pipeline-base',exact,{jobId:id,sourceSha:row.sha});}
 const candidates=new Set(latest?[latest.value.jobId]:[]);for(const r of graph?.references||[])if(['current','latest','release','baseline','resume','archive-owner','reconciliation'].includes(r.referenceKind))candidates.add(r.referenceJobId);
 for(const id of candidates){const file=path.join(root,'candidates',id,'payload/receipt.json'),candidate=readControl(file,controls,{optional:true});if(candidate){const p=projectKnownAuthority('archive-candidate-receipt',candidate.value,candidate.control);references.push(...p.references);unknownReaders.push(...p.unknownReaders);}}
 const directory=path.join(root,'uses');files.canonical(directory);
 if(!fs.existsSync(directory))controls.push({path:directory,absentDirectory:true});
 else{files.directory(directory);const entries=fs.readdirSync(directory).sort();need(entries.length<=2048,'Bounded Pipeline current uses required');controls.push({path:directory,selectedEntries:entries});for(const name of entries){need(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.json$/.test(name),'Unknown Pipeline use marker');const c=readControl(path.join(directory,name),controls,{maximum:4096});strictKeys(c.value,['releaseId','pid']);need(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(c.value.releaseId)&&Number.isSafeInteger(c.value.pid)&&c.value.pid>0,'Unknown Pipeline use binding');ref(references,{...c.control,authorityKind:'pipeline-release-use'},'configured-release-use',path.join(root,'candidates',c.value.releaseId,'payload'));}}
 if(jobsPresent)need(equal(names,fs.readdirSync(jobs).sort()),'Pipeline job namespace changed');else{files.canonical(jobs);need(!fs.existsSync(jobs),'Pipeline job namespace appeared during inspection');}
}
// Reviewed legacy code profiles declare a finite input scope. They do not
// adopt legacy payloads into retirement. A new/changed entrypoint, transitive
// helper or input schema remains unknown; no age or terminal-PID inference.
const FIXED_CONTROLLER_MODULES=Object.freeze({"scripts/deploy/pipeline-archive-candidate.cjs":"be72c0adcbe15515dea431651e44cb13906c39928c2155da0e991d73662b5881","scripts/deploy/pipeline-release-admission.cjs":"af4bc604624e271e4c6305caff48867d54d19f877b565f154fa6a2aa16e0f849","scripts/deploy/pipeline-controller-artifacts.cjs":"96a0a92bc2ceb29cbf90b8ac56d35d711cdec89d1c0f320d55e393504676227e","scripts/deploy/pipeline-controller-maintenance.cjs":"b96b4ada2bb0e3ee1b4628d27a28e8bbbb8d4fce48858fff4df7973d2b7e72e7","scripts/deploy/pipeline-artifacts.cjs":"be1412789195e1f1bc5f25e251d3ab53717103c2103d707f15949d51d9d5838e","scripts/deploy/shared-release-payload.cjs":"c9a40eb3d95b5b655732c71a9e66b83dfe7ee60d84d2d6055bedf62ea14cfbd2","scripts/deploy/clone-controller-app.py":"1573a249323545df8063cb3bc643281d1b32c568c1f655113c0dbd0764a9e66a","scripts/deploy/clone-pipeline-archive.py":"e3a6d1c283c8c48e2dce2e9aeca73dec22aa42c375edf8a16ac448eebccda332","scripts/deploy/with-heavy-deploy-lease.js":"d6442340bdb66b39717d9d219492367ed19b96a8ea43175adb5acba69ca8b086","scripts/dev/low-resource-run.js":"dd51d67ecbc1f1bfa3d5a887de4f00be15b06e817e54fc4a586a90bebf3f050e","scripts/dev/cpu-work-capacity.js":"b1cba33cdba39493faeeaf153e2ea673c042f56443ad6da79b7854c587dfb537","scripts/dev/create-task-worktree.py":"66054b4b662b9865d0d0264babf2cd5c7d8a3cac3990e1ab04fe61b38a109b79","packages/desktop-app/scripts/utils/managed-macos-signing-keychain.js":"a2f9647f4ee3f12055d6a73c157f2dab7455a76ab42eab2f4dafcc2341d2d0c7","scripts/deploy/managed-macos-unlock-keychains.py":"8b96749f6b6e5f3caf6d9b4fc3c133cef7e2f58e69583e02a68bd1c2adea4337"});
const FIXED_ARCHIVE_HELPERS=Object.freeze({"tooling/verify-dependency-reuse-12.cjs":"0e99d3cebb88a6234e288bff681ae47fae7f18d9ada0e225f123f0ef047273cf","tooling/refresh-workspace-types-12.cjs":"d271687e8646a69c9e234a4a46667386c633879dc5c37ad8cc05a76c504d9e25","tooling/diagnose-remaining-physical-payload-7.py":"3dd8cc17a13dbbd153aea897055671009180386e869ab11b72cbd624f8459cbe","tooling/materialize-workspace-packages.cjs":"10740e172085b461313ad8dd79edfa306f6568bb26a07cb512ee60f1e14a2f96","tooling/copy-portable-git.cjs":"9206c1e1776c2ed26480a00bf8551abaf0d33cd3aee7a0871fe60f81267e3237","source/scripts/deploy/customer-mac-native-guest.cjs":"36e685d685aa5429566bb80a83b2648d73129f7730de534c75504e222b26c06f","source/scripts/deploy/package-customer-mac-native-guest-archive.cjs":"9d73a3bd9967b7ea1e5786d54358b22bc0bc71bc2a0d934aecfca850ad0dd6da","source/scripts/deploy/customer-native-output-admission.cjs":"46f58eb8d4f523e9ebb36c37e82ed7a035c8bc8970839d7714fecbec092704fe","source/packages/desktop-app/electron-builder.customer-archive.config.cjs":"3c261317fe8c516ae291f3e1f107dab1fb88a52fce9cf2f44746dce83bbb2f97"});
function sourceDigest(file,expected,controls){const c=readControl(file,controls,{json:false,maximum:2*1024**2});need(c.control.sha256===expected,'Unknown fixed-input reader source version');return c;}
function fixedScope(scopes,component,control,references){
 for(const p of [...new Set(scopes)])ref(references,{...control,authorityKind:'verified-fixed-input-reader'},'fixed-reader-input-scope',p);
 return scopes.every(p=>!overlaps(p,component.path));
}
function fixedController(value,control,controls,component,references){
 try{
  strictKeys(value,["kind","operationId","root","control","state","baselineSource","baselineBranch","node","nodeSha256","nodeVersion","toolingSource","moduleSha256","archives","deviceId","rsaFingerprint","ownerPid","ownerFingerprint","baselineRevision","controllerRevision","signingIdentity","unlockResource","unlockResourceSha256","unlockInnerSha256","registration","label","nodePath","scope","launched","registrationSha256","registrationStamp","scratch","candidateState","priorOperation","reuseExistingBaselineSource","at","scratchStamp","controlStamp","scratchNative","finiteLockRoot","finiteLockStamp","finiteNative","priorReceiptSha256","sourceOnly","queued"]);need(value.kind==='agle-controller-service-assemble-inspect-operation-v1'&&value.control===path.dirname(control.path)&&value.state===path.join(value.control,'state')&&UUID.test(value.operationId)&&SOURCE.test(value.toolingSource)&&SOURCE.test(value.baselineRevision)&&SOURCE.test(value.controllerRevision),'Unknown fixed controller operation schema');
  need(equal(value.moduleSha256,FIXED_CONTROLLER_MODULES),'Unknown fixed controller module closure');
  const entry=sourceDigest(path.join(value.control,'assemble-inspect.cjs'),'335bfae0fe04f6751ee0a786a02ccdf68c0561df3870af025931b10b603107a0',controls);sourceDigest(path.join(value.control,'common.py'),'2b04e091c9620ff18e279bce5f0522d917f498073e60db37822120d99d0ccd97',controls);
  for(const [relative,digest]of Object.entries(FIXED_CONTROLLER_MODULES))sourceDigest(path.join(exactPath(value.root),relative),digest,controls);
  need(value.scratch===path.join(value.control,'scratch')&&Array.isArray(value.archives)&&value.archives.length===2&&value.archives[0].source===value.baselineRevision&&value.archives[1].source===value.controllerRevision,'Unknown fixed controller archive binding');
  for(const a of value.archives){strictKeys(a,['releaseId','source','archive','sha256','parentReceiptDigest'],['bytes']);need(typeof a.releaseId==='string'&&/^[A-Za-z0-9._-]+$/.test(a.releaseId)&&SOURCE.test(a.source)&&SHA.test(a.sha256)&&SHA.test(a.parentReceiptDigest),'Unknown fixed controller archive');exactPath(a.archive);}
  const manifest=readControl(path.join(value.control,'manifest.json'),controls);need(Object.keys(manifest.value).length<=128&&Object.entries(manifest.value).every(([name,digest])=>/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(name)&&name!=='.'&&name!=='..'&&SHA.test(digest)),'Unknown fixed controller private control scope');
  need(object(value.priorReceiptSha256)&&Object.entries(value.priorReceiptSha256).every(([name,digest])=>/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(name)&&name!=='.'&&name!=='..'&&SHA.test(digest)),'Unknown fixed prior receipt scope');
  const scopes=['root','control','state','baselineSource','node','unlockResource','registration','nodePath','scratch','candidateState','priorOperation'].map(k=>exactPath(value[k]));scopes.push(...value.archives.map(a=>a.archive));
  return fixedScope(scopes,component,control,references);
 }catch{return false;}
}
function fixedNativeArchive(directory,names,controls,component,references){
 try{
  const runs=names.filter(n=>/^run-archive-compile-phase-v\d+\.py$/.test(n)),compiles=names.filter(n=>/^archive-compile-phase-v\d+\.cjs$/.test(n));need(runs.includes('run-archive-compile-phase-v30.py')&&compiles.includes('archive-compile-phase-v28.cjs')&&!runs.some(n=>Number(/v(\d+)/.exec(n)[1])>30)&&!compiles.some(n=>Number(/v(\d+)/.exec(n)[1])>28),'Unknown current fixed archive source version');
  const run=sourceDigest(path.join(directory,'run-archive-compile-phase-v30.py'),'9c9b068757e34205815ed783f477e53bc03e5bfb7175241f8af41b2c9419b109',controls),compile=sourceDigest(path.join(directory,'archive-compile-phase-v28.cjs'),'d8690ca654a195ae7f75adbc62baa1aff8b63f990351b5750037dac654e5f417',controls);
  const source=/^const source=("[^"\n]+"), tooling=__dirname, commit="([a-f0-9]{40})";/m.exec(compile.source),python=/^r=Path\(("[^"\n]+")\)$/m.exec(run.source);need(source&&python&&JSON.parse(source[1])===JSON.parse(python[1]),'Fixed archive execution root changed');const root=exactPath(JSON.parse(source[1]));
  for(const [relative,digest]of Object.entries(FIXED_ARCHIVE_HELPERS)){const [base,...rest]=relative.split('/');sourceDigest(path.join(base==='source'?root:directory,...rest),digest,controls);}
  const plan=readControl(path.join(directory,'archive-build-plan-12.json'),controls),input=readControl(path.join(directory,'archive-input-12.json'),controls);const p=projectKnownAuthority('customer-native-archive-plan',plan.value,plan.control),i=projectKnownAuthority('customer-native-archive-input',input.value,input.control);need(p.complete&&i.complete&&plan.value.sourceCommit===source[2]&&input.value.sourceCommit===source[2]&&input.value.appPath===plan.value.appPath&&path.dirname(plan.value.releaseDirectory)===path.join(root,'release')&&/^customer-native-guest-[a-f0-9-]{36}$/.test(path.basename(plan.value.releaseDirectory)),'Unknown fixed archive input/plan binding');
  need(!names.some(n=>/^archive-(?:build-plan|input)-(\d+)\.json$/.test(n)&&Number(/-(\d+)\.json$/.exec(n)[1])>12),'Newer fixed archive input requires fresh source compatibility');references.push(...p.references,...i.references);
  return fixedScope([root,directory,plan.value.releaseDirectory],component,compile.control,references);
 }catch{return false;}
}
function historicalFixedPaths(v,c,references){
 // These fields are explicit original inputs in the observed rollout/assembly
 // audit schemas. This does not certify execution closure or select a job.
 const fields={
  'agle-canonical-full-bab-operation-v1':['artifactDirectory','expectedOwnerApp','root','priorOperation'],
  'agle-controller-service-assemble-inspect-operation-v1':['root','baselineSource','state','candidateState'],
  'migration-current-managed-host-source-preparation-v1':['sourceGuest','controlGuest'],
  'mike-original965d-bab-service-assembly-review-v1':['baselineDirectory','controllerDirectory','baselineSource','outputDirectory'],
 }[v.kind];
 if(fields)for(const field of fields)if(v[field]!==undefined)ref(references,{...c,authorityKind:'original-legacy-explicit-input'},'legacy-explicit-'+field,v[field]);
 if(Array.isArray(v.archives)&&v.archives.length<=16)for(const a of v.archives)if(object(a)&&typeof a.archive==='string'&&SHA.test(a.sha256||''))ref(references,{...c,authorityKind:'original-legacy-explicit-input'},'legacy-explicit-delta-zip',a.archive,{assetSha256:a.sha256});
}
function configuredCodeRoots(rows,root,selectedRoots){
 need(Array.isArray(rows)&&rows.length<=64,"Bounded configured executable roles required");
 for(const row of rows){exactPath(row.source);const relative=path.relative(root,row.source);if(relative&&!relative.startsWith(".."+path.sep)&&relative!==".."&&!path.isAbsolute(relative)){const parts=relative.split(path.sep);need(parts.length>=2,"Configured generated entrypoint must have its own root");selectedRoots.add(path.join(root,parts[0]));}}
}
function frozenInputs(root,controls,references,unknownReaders,component,selectedRoots=new Set(),nativeOwners=new Map()){
 files.directory(root,true);const names=fs.readdirSync(root).sort();need(names.length<=4096,'Bounded generated control namespace required');controls.push({path:root,selectedControlNamespace:names});
 for(const name of names){
  const directory=path.join(root,name),s=fs.lstatSync(directory);if(!s.isDirectory()||s.isSymbolicLink())continue;
  const operation=path.join(directory,'operation.json');files.canonical(operation);
  // A declared material input preserves its exact path and native identity.
  // It does not select an executable role in its containing directory. Only
  // actual configured/native entrypoints make this an unknown code reader.
  const selected=selectedRoots.has(directory);
  if(fs.existsSync(operation)){const c=readControl(operation,controls,{maximum:131072});historicalFixedPaths(c.value,c.control,references);
   if(selected){if(Array.isArray(c.value.archives)&&typeof c.value.candidateState==='string'){const begin=controls.length,verified=fixedController(c.value,c.control,controls,component,references)&&controls.slice(begin).filter(c=>c.readerSource).every(c=>(nativeOwners.get(directory)||[]).every(owner=>sourcePredatesOccurrence(c,owner)));const p=projectKnownAuthority('controller-archive-operation',c.value,{...c.control,fixedInputCodeVerified:verified});references.push(...p.references);unknownReaders.push(...p.unknownReaders);for(const d of p.discover){const v=readControl(d.path,controls);const q=projectKnownAuthority(d.kind,v.value,v.control);references.push(...q.references);unknownReaders.push(...q.unknownReaders);}}else unknown(unknownReaders,'selected-frozen-operation','Actual selected/native operation schema/source input contract is unadopted',c.control);}
   else controls.push({path:operation,unselectedAudit:true,terminalStateInferred:false});
  }
  if(selected&&!fs.existsSync(operation)&&!/^customer-archive-tooling-[a-f0-9-]{36}$/.test(name))unknown(unknownReaders,'selected-frozen-entrypoint','Actual native/current generated entrypoint has no qualified typed input contract',{path:directory,sha256:'0'.repeat(64)});
  if(/^customer-archive-tooling-[a-f0-9-]{36}$/.test(name)){
   files.directory(directory,true);const entries=fs.readdirSync(directory).sort();need(entries.length<=4096,'Bounded current archive controls required');controls.push({path:directory,selectedFixedArchiveEntries:entries});
   const begin=controls.length,verified=fixedNativeArchive(directory,entries,controls,component,references)&&controls.slice(begin).filter(c=>c.readerSource).every(c=>(nativeOwners.get(directory)||[]).every(owner=>sourcePredatesOccurrence(c,owner)));if(!verified){const ids=entries.map(n=>/^archive-build-plan-(\d+)\.json$/.exec(n)).filter(Boolean).map(m=>Number(m[1]));if(ids.length){const id=Math.max(...ids);for(const [kind,file]of [['customer-native-archive-plan','archive-build-plan-'+id+'.json'],['customer-native-archive-input','archive-input-'+id+'.json']]){const c=readControl(path.join(directory,file),controls);const p=projectKnownAuthority(kind,c.value,c.control);references.push(...p.references);unknownReaders.push(...p.unknownReaders);}if(selected)unknown(unknownReaders,'frozen-native-archive-reader','Actual current fixed-input source/control profile is unqualified',{path:directory,sha256:hash(JSON.stringify(entries))});else controls.push({path:directory,unselectedAudit:true,terminalStateInferred:false});}}
   need(equal(entries,fs.readdirSync(directory).sort()),'Fixed archive control namespace changed');
  }
 }
 need(equal(names,fs.readdirSync(root).sort()),'Generated frozen control namespace changed');
}
function sourceRoot(script){
 exactPath(script);const matches=['/scripts/deploy/','/packages/pipeline-app/scripts/','/packages/desktop-app/scripts/','/packages/host-app/scripts/'].filter(marker=>script.includes(marker));need(matches.length===1,'Unknown selected reader source root');return script.slice(0,script.lastIndexOf(matches[0]));
}
function sourcePredatesOccurrence(control,owner){const started=BigInt(owner.startSeconds)*1000000000n+BigInt(owner.startMicroseconds)*1000n;return BigInt(control.native[7])<=started&&BigInt(control.native[9])<=started;}
// Exact reviewed invocation/source profiles for two orchestration roles that
// cannot select normal Mac package payloads. Changed versions remain readers
// of unknown capability; source on disk must predate each native occurrence.
const NONPAYLOAD_ROLES=Object.freeze({"package-cd-bootstrap":{"files":{"packages/pipeline-app/scripts/package-cd-build-current.cjs":"2a3fd42d03d6ec9354ea8226c207eedf5249802f178bae9b17d1dbd292d10061","packages/pipeline-app/scripts/package-cd-capacity-status.cjs":"a0b1df4169806570a15b50f0784554d4953c5164214fa86f4d0af9df56772ea9","packages/pipeline-app/scripts/package-cd-controller.cjs":"6a18141c9689bcbd0e7276472bc5709f95433c036ac6ba509eb652b81315c1c9","packages/pipeline-app/scripts/package-cd-dispatch-reservation.cjs":"815bf6a2c352b6d5b7ab54deff0995ffc99988f08723c117c17a1041598949b8","packages/pipeline-app/scripts/package-cd-dispatcher.cjs":"958440e5fc6fee4097505784f5a2d9630b94aeaa6a22546e0f6a7ebf0fdfd726","packages/pipeline-app/scripts/package-cd-failed-build.cjs":"4ea28f32ebceee0ae93a97b2ddfb89792d7c918007fe243a095d08d7b6cb71d4","packages/pipeline-app/scripts/package-cd-host-mac.cjs":"647b6d067220fdc79939afb8e423076f72176f5c595924107ba15c3d01fe8253","packages/pipeline-app/scripts/package-cd-host-mac.schema.json":"b599e87c619fa550e0ebc1cdf01ba4e4f74d5814098c6bc4f1e10c7d60aec575","packages/pipeline-app/scripts/package-cd-host-yaml.cjs":"3db60c0c407da2b8de668937ee0b1e7be0b2c85734d4b27e4cc3d6bcdaf1f208","packages/pipeline-app/scripts/package-cd-install.cjs":"62e4a83666625b995841bc7f84acc99b0b9fea0abe89eeb51600a0b6874b2ead","packages/pipeline-app/scripts/package-cd-mobile-candidate.cjs":"eeefe90474a88425e67c4037dd47598662b709f9a20d1c4739ddd249ba93c749","packages/pipeline-app/scripts/package-cd-mobile.cjs":"659a2e7576b1ea4e7a92f0c1e97ce6ac334e99ca7f47f116d32877ba2626b05b","packages/pipeline-app/scripts/package-cd-public-api-reconcile.cjs":"516ad1842f2ca7dcecc1ed7dddd699cc12ba4552efd0de6878c12fc2c67dc22b","packages/pipeline-app/scripts/package-cd-recovery.cjs":"6d505b36f1e43cb741cc1ade2d18be54f393d9f22d8e9ad6283a142e9a4d38df","packages/pipeline-app/scripts/package-cd-retry-admission.cjs":"557c381566b3c2d6b7bfea73af8a85dc05913bd7fc68f54e00494ac5e2293a93","packages/pipeline-app/scripts/package-cd-storage.cjs":"fc4facb3004b86c3f99d5e5a75e03b485a6c905e5e8ec688021b16325b65a188","packages/pipeline-app/scripts/package-cd-store-observations.cjs":"d526fe23f628db2bf34df93ddb319be22030f368917bce95d17ed79b328091b8","packages/pipeline-app/scripts/package-cd.cjs":"8828a1f810e72732b918f09c6a0da627754d1d261a860ebb32db704dde62a421","packages/pipeline-app/src/package-cd-report.cjs":"aa5cf749a0ecef7a09d6c0e096c9f0bfa1a7042ce30268a7b3bcab262ae26207","scripts/deploy/cloudflare-deploy-auth.cjs":"379103b7310bcf0dcbf591d98900c20ea11dde7259c13f76f1d060b679f2c4b4","scripts/deploy/customer-controller-entry.schema.json":"b244ead14b726c0bcc99566b15a64d13a4628deb8cd1a6e0b41d530e60687b79","scripts/deploy/customer-controller-package.cjs":"0b0d1773e61fc99d3ab8cbd387c811a1b5af4ea9c7ed8461c6c5ab1dae26b0fd","scripts/deploy/customer-controller-package.schema.json":"973cd32f3ae7dd13f5d26301c6792bee5c78f8982534a054873133df71bf81ad","scripts/deploy/customer-controller-restore.schema.json":"a8b156f1b7b9f8a0ed43a79351c1f182ce1b26e33bcc44d3dfe1a1dea9a9f4a8","scripts/deploy/customer-controller-windows-custody.cjs":"f91d6aeb3e8387b1f793f7d97f0338fd631669b1f989bf7ad3718a2132eb72b9","scripts/deploy/customer-controller-windows-custody.schema.json":"cbafbe05a22b157124d18d1cd2aef0fa95e29131a4d33f0a422e8e71f73ead32","scripts/deploy/customer-guest-archive.schema.json":"fef87c62171a8fa801e75765daa1445a0c809f49535750f02284c7b00341520b","scripts/deploy/customer-host-entry.schema.json":"938e7dca74d8b1a71798acf9bc4229814498998661332fbbff01a56971dd03df","scripts/deploy/customer-installer-manifest.schema.json":"b4817597ac6f9b0dd5a705e2606d1c55aa3d6f408eb085d60711266dbe842893","scripts/deploy/customer-installer-windows-manifest.schema.json":"e9461e23e0937396669f89ccf7b3009488b649b7883d328b6cd866a9daa9f24e","scripts/deploy/customer-mac-factory-bundle.cjs":"b1ee2b3fae040c761ce4e6da7297d22635e202b65aa1502810609a54f2341708","scripts/deploy/customer-mac-factory-bundle.schema.json":"115181bd66ce3263af3afbfb1529e23c48c22e4ca249bfd0fca8089bec7d2c66","scripts/deploy/customer-windows-guest-baseline.schema.json":"912ebcca3034a78c9c2cf150c11a2cb1c8c0e5a2e4f71d05ba4e2d3a22b7a5c8","scripts/deploy/customer-windows-signature.cjs":"89b182bd6923572fbd983621078b27b81a81456221d1238627320f12c52a102c","scripts/deploy/heavy-deploy-lease-disk-admission.cjs":"b1c7c0f3779ea091fdbd084b1c9729c845d8a0dd8b45d3f26f61a1cf40a6c3c3","scripts/deploy/host-release-privacy.cjs":"e8c4911b17003a1e617b66d4a7cfd90bfd3ea39985ab7ac8a2f775c8ffc76c33","scripts/deploy/managed-controller-entry.schema.json":"8e8dc5cd76e575d2ba8ac407d969b0549d16dac1973a9bcba0fead8bab9ff69a","scripts/deploy/managed-host-installer-manifest.schema.json":"c113246a6e82ec2479eb6ee3b68d7f3d260594e1154431eb4957195972044937","scripts/deploy/managed-host-windows-installer-manifest.schema.json":"74682f0bb46029dca5272e998570aa97d227929a1fffeff7fa09992de7e73988","scripts/deploy/native-package-manager.cjs":"fef96749e6894da4b04d064f1b46e782dac917e3980f146efe3428c9fd199314","scripts/deploy/package-customer-mac.cjs":"3574594b0eb88527a512379ba810f3652b02cc46a6822511da73b178fd693474","scripts/deploy/package-receipt-files.cjs":"9b6094eb795a8cf5a4d799f9808d1ec467e12680c81d37b4949a2c960bce5580","scripts/deploy/pipeline-android-preparation-proof.cjs":"055a7fd8c4ec0cc7f5d73791358149257e713abe7bdd8870f03380ac240464e9","scripts/deploy/pipeline-android-source-admission.schema.json":"beb0afc72558ba9232e278baa5dac7b8d618cd4819f9f920cc3efd1eecf65059","scripts/deploy/pipeline-android-source-reuse.cjs":"7d72ea2d6757239dfec3ce1e70c365f500bcb993c50859b0adc0ecb9e952003a","scripts/deploy/pipeline-build-cache.cjs":"c2b6df1bf8fe17b5b8b7c06265d099ebb69793e59f7ec81e5d377da18d375959","scripts/deploy/pipeline-build-lane.cjs":"52d471f931f7ae3cac661d144c7e80e7cf8404c659f506ea386f45a5d38ba446","scripts/deploy/pipeline-build-workspace.cjs":"371f96f69797598eb16c3dde12eb70311af8e93e74f3e0b681894cf2a75144de","scripts/deploy/pipeline-disk-budget.cjs":"a6af0caa54407e7dfd9faf9d2f413d6bb35fdd01955d3cd5603231c1a6d35a7e","scripts/deploy/pipeline-generated-route-proof.cjs":"b20862aa594d40470de2e36a3fb010356f41c568ca1330ab5bab5f2c9e3d86f4","scripts/deploy/pipeline-host-artifact-import.cjs":"0a306f60b9ddcb9804ffe85a0108812b4cd0e87281f69d130180bdcae16bcb73","scripts/deploy/pipeline-host-artifact-source.schema.json":"9a8362f953546247b28edac822e908af4a5c01b450f84c47fb0e468681d58eb8","scripts/deploy/pipeline-host-cache.cjs":"ea3c094b4791a13fd26f5060592af1edd5ff90031cbc09c6d17608b02f36410b","scripts/deploy/pipeline-host-cache.schema.json":"fa6a4a3534284c9c7a1ac3a62373b64d02ba545ed47b2d0c8fa8f1d26b840955","scripts/deploy/pipeline-host-controller-transport.cjs":"816f8c80a22a2f0a14e9e5a12bb274cb27ec08cbaf327dc253099534fe440616","scripts/deploy/pipeline-host-controller-update.cjs":"15751d679ca6b81be2e3d00b7bd06c659be6efd0766dd164bc93621550959f2f","scripts/deploy/pipeline-host-controller-update.schema.json":"877a58a3702008574a4523bd55fcc8037d14b67a38aaad63fa707ead6467cc75","scripts/deploy/pipeline-host-dependencies.cjs":"4000c31553ea4bdcf1b3c3c086b96aeb0180d2e69abaed4475769d7adec119a8","scripts/deploy/pipeline-host-producer-admission.cjs":"07a3527a251c8d050fcdf4070db3e0bf4f56731ba279c44d3372734c1d5bde71","scripts/deploy/pipeline-host-producer-admission.schema.json":"0ffb34d72289ff5f01781bda8b91447735563f7528d946b0137810a2b108418e","scripts/deploy/pipeline-host-producer-recipe.schema.json":"40e9bf7a0c9d80b31ecf2531d3d17d1caa8771b2aa6cd29cea69065b2c3ffd04","scripts/deploy/pipeline-host-producer.cjs":"0ed119ab3e5c14277aa0b4182a7afa545942e9868a6a4712cd8d4357cd899b79","scripts/deploy/pipeline-host-producer.schema.json":"58c0c6ab16bf63a2375486d57f50c9a481fc50f04424a4ce2747cd7996dc39a0","scripts/deploy/pipeline-host-recipe-policy-index.schema.json":"707e9151d1e253ee33b2744aca7bab42710343157057fef3b880282c46a81124","scripts/deploy/pipeline-host-retention.cjs":"deb5a65f816f1eb23e1369d4cbec95b2b51013a71b5a22ba6a56b08d01cc69ef","scripts/deploy/pipeline-lane-layout.cjs":"4325c6487a553d278e2c5fa8c87be56bcc62fceb0842733da0c41e135314a289","scripts/deploy/pipeline-mobile-stores.cjs":"ad2fedfe8273d451a62c1899c9de6c0ed38f50b13c02c8d728ba4c08300045d2","scripts/deploy/pipeline-original-host-capacity.cjs":"db7be7e8e564e80a56d750b87242f4ba70b184027c509ce78061883e0ddf3e43","scripts/deploy/pipeline-package-root.cjs":"4c6e5614e6db0ebd08f17f19823de9d36eb579ba4bc381befca1893eb7f4ff89","scripts/deploy/pipeline-package-store.cjs":"06d86a81be6bca955c821b5d0f15576331fc8bd5c5cc546961c51bba05c59b02","scripts/deploy/pipeline-pnpm-import.cjs":"9722e157f39864d2212f9a591126ec3331865d59bd6a4fdc801213f25b3c45e4","scripts/deploy/pipeline-public-worker-publication.cjs":"11e35ed981c5a46519a9fe93a6ef516271ce08eea249f4c170ff767e103f91d4","scripts/deploy/pipeline-public-worker-publication.schema.json":"7c5b93fcca01cbb7797aeede841634c09d708bc30e61607cf81b9f6dd17996a9","scripts/deploy/pipeline-resource-lifecycle.cjs":"b9f4bbfe8a42908880ce175789000d4d8d9e08513a5aefcd6f37a49d60972eb2","scripts/deploy/pipeline-resource-lifecycle.schema.json":"6918267ae8c112752d9b42ec78bd94d79bd4831a58cf487fb982f913f275a9f6","scripts/deploy/pipeline-resource-windows-occurrence.cjs":"5800c96cfd9774d726091ba6518e15452d4025434eaf038be737b32923aefb4e","scripts/deploy/pipeline-source-owner.cjs":"dfdd805400693ae557a171c54ac3609eed45b5b38f952e03602a42df5c233aca","scripts/deploy/pipeline-source-reuse.cjs":"b4e72ec0a46920a1e45a62fc95a3d923073a8ca40c2250f0fc3e3df02ded2eae","scripts/deploy/pipeline-web-retained-preparation.cjs":"2e8b14588aa52b40864c89f99af878208ba8e73af180f364a62ff4f97389f787","scripts/deploy/pipeline-windows-private.cjs":"04dffce7f3cb10aa04c19c65da10b5018e7caf012e426e3896471144ceecf313","scripts/deploy/release-timings.cjs":"214a405559c9ba0c081ca73c11b5f186462c1f6d2099e95ecacc9b208d6c8e2e"},"absent":["packages/desktop-app/scripts/utils/generated-output-git-guard.cjs","packages/public-api/infra/scripts/verify-remote-ui.cjs"]},"resource-inspector":{"files":{"packages/desktop-app/scripts/utils/generated-output-git-guard.cjs":"ac7246e098dfb6ea2e9ae34f5cd1694346810d42d64d8c2264bc33a3b4b2c08e","packages/public-api/infra/scripts/verify-remote-ui.cjs":"a99f38fd8f904d378a3005e6bdc7f2af17f8ff86b3fc1b5d1564351d8705fded","packages/types/schema/pipeline-native-recovery-job.schema.json":"08abab6eb58e412324faa804f7b63df6f7f41945b38cf457a08192cd7e5f2266","scripts/deploy/cloudflare-deploy-auth.cjs":"379103b7310bcf0dcbf591d98900c20ea11dde7259c13f76f1d060b679f2c4b4","scripts/deploy/customer-controller-entry.schema.json":"580085c7e386a5a003cceadbfe906545b799693cdd76d2b5da20db6f1429ec93","scripts/deploy/customer-controller-package.cjs":"0b0d1773e61fc99d3ab8cbd387c811a1b5af4ea9c7ed8461c6c5ab1dae26b0fd","scripts/deploy/customer-controller-package.schema.json":"973cd32f3ae7dd13f5d26301c6792bee5c78f8982534a054873133df71bf81ad","scripts/deploy/customer-controller-restore.schema.json":"a8b156f1b7b9f8a0ed43a79351c1f182ce1b26e33bcc44d3dfe1a1dea9a9f4a8","scripts/deploy/customer-controller-windows-custody.cjs":"61db941caf19bc7a8218332bf2dd1bf2af05c0f356db0b0af10f12fa7a6da2ea","scripts/deploy/customer-controller-windows-custody.schema.json":"1753c416be111a3ca8728de316d28d24229010141c496eecd004aac2a10ebb91","scripts/deploy/customer-host-entry.schema.json":"938e7dca74d8b1a71798acf9bc4229814498998661332fbbff01a56971dd03df","scripts/deploy/customer-installer-manifest.schema.json":"b4817597ac6f9b0dd5a705e2606d1c55aa3d6f408eb085d60711266dbe842893","scripts/deploy/customer-installer-windows-manifest.schema.json":"e9461e23e0937396669f89ccf7b3009488b649b7883d328b6cd866a9daa9f24e","scripts/deploy/customer-mac-factory-bundle.cjs":"ed87ca42ebbf01523a6ccffb313f6867e79aef027395ece6d8dea0fb57acb995","scripts/deploy/customer-mac-factory-bundle.schema.json":"94b0ca9da35b9df119802578109c42a8aef61749f4ca6d0e4d69c34ee10bd8b7","scripts/deploy/customer-windows-release.cjs":"c868edb91b24e91c599ced39ed5d543f988048865653fc8eb6b8855a6a288786","scripts/deploy/customer-windows-signature.cjs":"89b182bd6923572fbd983621078b27b81a81456221d1238627320f12c52a102c","scripts/deploy/desktop-release-storage.cjs":"c2929a42191c2fe9d2fd93ecea69a17c88f99fa8b943484f443087a7fbfa7c49","scripts/deploy/github-package-contract.cjs":"ce1171f87c24a9b46405ad8788d9a947f3bb0966471845eab7cb3da503b0ac9f","scripts/deploy/github-package-release.schema.json":"40aeca0f9f8e30dd12f0bc6db34aea5d576bd12f8b04b2f5a37e5be51c2b8c4a","scripts/deploy/host-release-privacy.cjs":"e8c4911b17003a1e617b66d4a7cfd90bfd3ea39985ab7ac8a2f775c8ffc76c33","scripts/deploy/managed-controller-entry.schema.json":"18f882526d34622a3ca5c33d0697e7cecee64ca04870edc6ebdb7f0ee677c95d","scripts/deploy/managed-host-installer-manifest.schema.json":"c113246a6e82ec2479eb6ee3b68d7f3d260594e1154431eb4957195972044937","scripts/deploy/managed-host-windows-installer-manifest.schema.json":"74682f0bb46029dca5272e998570aa97d227929a1fffeff7fa09992de7e73988","scripts/deploy/native-package-manager.cjs":"fef96749e6894da4b04d064f1b46e782dac917e3980f146efe3428c9fd199314","scripts/deploy/package-customer-mac.cjs":"3574594b0eb88527a512379ba810f3652b02cc46a6822511da73b178fd693474","scripts/deploy/pipeline-android-preparation-proof.cjs":"055a7fd8c4ec0cc7f5d73791358149257e713abe7bdd8870f03380ac240464e9","scripts/deploy/pipeline-android-source-admission.schema.json":"beb0afc72558ba9232e278baa5dac7b8d618cd4819f9f920cc3efd1eecf65059","scripts/deploy/pipeline-android-source-reuse.cjs":"7d72ea2d6757239dfec3ce1e70c365f500bcb993c50859b0adc0ecb9e952003a","scripts/deploy/pipeline-build-cache.cjs":"c2b6df1bf8fe17b5b8b7c06265d099ebb69793e59f7ec81e5d377da18d375959","scripts/deploy/pipeline-build-lane.cjs":"e25412de8cc0d5f138033864f04ba29d8c180fe4b33ffdbaaa398df2fa8089fc","scripts/deploy/pipeline-build-workspace.cjs":"371f96f69797598eb16c3dde12eb70311af8e93e74f3e0b681894cf2a75144de","scripts/deploy/pipeline-customer-download-contract.cjs":"e2e9148205ec58c29e08a6db38ff59c983852afdacc23fef469e54bdecb1ef39","scripts/deploy/pipeline-customer-download-producer.cjs":"5c788b2a9a72ba6b302b0f028b73f60b17ef0cbe942412a77ba0a6b0d732c1f4","scripts/deploy/pipeline-customer-download-producer.schema.json":"7e3710363745d94ef5b4f531ae5bfe6e8964a178a32f4df1e9a3f8fceefb8564","scripts/deploy/pipeline-customer-download-receipt.schema.json":"10ea69a815701b45c804e77f3222688e0cb53d24259061dc4e0c7b1963eb6eab","scripts/deploy/pipeline-customer-download-release.cjs":"1af2eff6b44f45730c088c382264c2eec740c5154ae579e0e3fe462a7f74cfec","scripts/deploy/pipeline-disk-budget.cjs":"b5473993a1c84233a663f3565bfae5420d6e4f7598c8aec9b23940094a161905","scripts/deploy/pipeline-generated-route-proof.cjs":"b20862aa594d40470de2e36a3fb010356f41c568ca1330ab5bab5f2c9e3d86f4","scripts/deploy/pipeline-host-artifact-import.cjs":"0a306f60b9ddcb9804ffe85a0108812b4cd0e87281f69d130180bdcae16bcb73","scripts/deploy/pipeline-host-artifact-source.schema.json":"276b8b0311931e6a71fa422c74667f43dfa607366a4d67dd9c5ed8110df6a1c9","scripts/deploy/pipeline-host-cache.cjs":"ea3c094b4791a13fd26f5060592af1edd5ff90031cbc09c6d17608b02f36410b","scripts/deploy/pipeline-host-cache.schema.json":"fa6a4a3534284c9c7a1ac3a62373b64d02ba545ed47b2d0c8fa8f1d26b840955","scripts/deploy/pipeline-host-controller-transport.cjs":"816f8c80a22a2f0a14e9e5a12bb274cb27ec08cbaf327dc253099534fe440616","scripts/deploy/pipeline-host-controller-update.cjs":"15751d679ca6b81be2e3d00b7bd06c659be6efd0766dd164bc93621550959f2f","scripts/deploy/pipeline-host-controller-update.schema.json":"877a58a3702008574a4523bd55fcc8037d14b67a38aaad63fa707ead6467cc75","scripts/deploy/pipeline-host-dependencies.cjs":"4000c31553ea4bdcf1b3c3c086b96aeb0180d2e69abaed4475769d7adec119a8","scripts/deploy/pipeline-host-producer-admission.cjs":"07a3527a251c8d050fcdf4070db3e0bf4f56731ba279c44d3372734c1d5bde71","scripts/deploy/pipeline-host-producer-admission.schema.json":"0ffb34d72289ff5f01781bda8b91447735563f7528d946b0137810a2b108418e","scripts/deploy/pipeline-host-producer-recipe.schema.json":"40e9bf7a0c9d80b31ecf2531d3d17d1caa8771b2aa6cd29cea69065b2c3ffd04","scripts/deploy/pipeline-host-producer.cjs":"b2823a7564ae49aae8504a35a956e307e8702da5ebbeeff9d7daab786daae801","scripts/deploy/pipeline-host-producer.schema.json":"58c0c6ab16bf63a2375486d57f50c9a481fc50f04424a4ce2747cd7996dc39a0","scripts/deploy/pipeline-host-recipe-policy-index.schema.json":"707e9151d1e253ee33b2744aca7bab42710343157057fef3b880282c46a81124","scripts/deploy/pipeline-host-retention.cjs":"6451c256889e59f5848367b483bce59d8834ed2266057e9006e2e846d86b8984","scripts/deploy/pipeline-lane-layout.cjs":"4325c6487a553d278e2c5fa8c87be56bcc62fceb0842733da0c41e135314a289","scripts/deploy/pipeline-listener-update.cjs":"006dad04442d4ed5fcbc46bcbf76ff34991d307bb074e5275aa8e31ac09215fb","scripts/deploy/pipeline-listener-update.schema.json":"6fb67d3b4c386c3cd2fc378148ff58412c4f64fd94b51ce6d34fd0fc59a1f105","scripts/deploy/pipeline-local-archive.cjs":"4443f1940220b5ab17ad0b31ae3e62fa12446669335d761f9a914b2ebebbfde0","scripts/deploy/pipeline-native-desktop-qualification.cjs":"57a396a4cd431f7ed8edabcb7da5b3b1b4730c40656d6872997a83e703b2cb6a","scripts/deploy/pipeline-native-recovery-contract.cjs":"1192d80c7a4392f67c63741c10891df2dddbd63004afd6e156a4bb7653184623","scripts/deploy/pipeline-native-recovery-store.cjs":"62e54556eff4adae140462c9f5884c820aa9214d79f6adbeb58d0537ba5c88d0","scripts/deploy/pipeline-original-host-capacity.cjs":"a1e49cd5b49b3ac5b405e5f6c504954aeafce8b4e4cd662517e9f2f773e1759e","scripts/deploy/pipeline-package-root.cjs":"4c6e5614e6db0ebd08f17f19823de9d36eb579ba4bc381befca1893eb7f4ff89","scripts/deploy/pipeline-package-store.cjs":"c05e06687cbdabb956108b22b09547368632571945534c9fe10887c6ba215d91","scripts/deploy/pipeline-public-worker-publication.cjs":"11e35ed981c5a46519a9fe93a6ef516271ce08eea249f4c170ff767e103f91d4","scripts/deploy/pipeline-public-worker-publication.schema.json":"7c5b93fcca01cbb7797aeede841634c09d708bc30e61607cf81b9f6dd17996a9","scripts/deploy/pipeline-release-authorize.cjs":"7d447c0593b5c82ca0eddca545afe1e5158ff10a9f3bf00b9ba9a6dc5f26e3db","scripts/deploy/pipeline-resource-inspector.cjs":"bdd90f418115d8a933c1326d3dcd17f354b6cad872ea0dec2a61c3ce9e3a4d38","scripts/deploy/pipeline-resource-lifecycle.cjs":"b9f4bbfe8a42908880ce175789000d4d8d9e08513a5aefcd6f37a49d60972eb2","scripts/deploy/pipeline-resource-lifecycle.schema.json":"6918267ae8c112752d9b42ec78bd94d79bd4831a58cf487fb982f913f275a9f6","scripts/deploy/pipeline-resource-recovery.cjs":"ba8c9638b784df8a15507d27d02d12d63a87477a1461d480eff233d7bf0e3b1b","scripts/deploy/pipeline-resource-windows-occurrence.cjs":"4b41eebdc2a41f5e81c6436b19748f7389a0e52f5d164bbedbeb118e89701a97","scripts/deploy/pipeline-runner-connection.cjs":"b8123c0ae1275de41036b12d6ae7c692b60ed02f54fb0c4470232304efae1d0e","scripts/deploy/pipeline-runner-endpoint.cjs":"0813efd227235f44854beded76014f2584d42cbc6861d3ade6182fd7fc60920f","scripts/deploy/pipeline-source-owner.cjs":"dfdd805400693ae557a171c54ac3609eed45b5b38f952e03602a42df5c233aca","scripts/deploy/pipeline-source-reuse.cjs":"b4e72ec0a46920a1e45a62fc95a3d923073a8ca40c2250f0fc3e3df02ded2eae","scripts/deploy/pipeline-tooling-retention.cjs":"9b54df46a6dfa1c4ef759c86753bea2e2f7d14bd78552e698c3c8a9f87c94eb2","scripts/deploy/pipeline-unsigned-archive.cjs":"2f4bec471cb266bee8bb439266454e4c0a254247b8c0c91faa2b83595dfc4560","scripts/deploy/pipeline-web-retained-preparation.cjs":"2e8b14588aa52b40864c89f99af878208ba8e73af180f364a62ff4f97389f787","scripts/deploy/pipeline-windows-listener-handoff.cjs":"a918a6f7831b9b4e2639ced7a89b7fa01a22c87d6dbfadba1418a8a43b42c41a","scripts/deploy/pipeline-windows-listener-handoff.schema.json":"5d6c072ab30770394a2071d00b1765f572ef76102c0d2e8c4554181861e1aaec","scripts/deploy/pipeline-windows-private.cjs":"04dffce7f3cb10aa04c19c65da10b5018e7caf012e426e3896471144ceecf313","scripts/deploy/pipeline-windows-runtime-publisher.cjs":"3b2e9ac5af129bf17205fccd8c4f6b0502ff134677b8897ec3c4dd138f9d41c3","scripts/deploy/pipeline-windows-runtime-publisher.schema.json":"e78633a06d622de03902d736b902af5e22d40f8cf0783ca208e7688561f2aacf","scripts/deploy/release-timings.cjs":"b0c7a50240966344aba6ad53f2cb3afeb3e9e9b4ddffc4bb2703e10efef678b7"},"absent":[]}});
function nativeInvocationUnchanged(row,owner){
 need(SHA.test(row.nativeCommandSha256||''),'Original selected invocation digest required');const r=spawnSync('/bin/ps',['-p',String(row.pid),'-o','command=','-ww'],{encoding:'utf8',timeout:3000,maxBuffer:65536,stdio:['ignore','pipe','pipe']});need(!r.error&&!r.signal&&r.status===0&&!r.stderr&&hash(r.stdout.trim())===row.nativeCommandSha256,'Selected native invocation changed');need(lifecycle.sameOccurrence(owner,lifecycle.occurrence(row.pid)),'Selected native invocation occurrence changed');
}
// A static watcher is metadata-only only while its original installed parent,
// durable pre-spawn marker and both exact native invocations remain unchanged.
function installedWatcherBinding(row,owner,root,config,controls){
 strictKeys(row.invocationRole,['kind','configPath']);need(owner&&owner.uid===process.getuid()&&row.nativeScriptTokenIndex===1,'Original installed watcher occurrence required');
 const file=path.join(config.value.stateDirectory,'controllers/watcher-active.json'),marker=readControl(file,controls,{canonicalJson:true,maximum:16384}),w=marker.value;
 const v2=w.kind==='aglit-package-cd-installed-watcher-v2'&&w.version===2;
 strictKeys(w,['kind','version','hostname','uid','launcherPid','launcherBirth','configPath','configSha256','directory','sourceCommit','node','createdAt',...(v2?['id','secretSha256','launcherNative']:[])]);
 need((v2&&UUID.test(w.id||'')&&SHA.test(w.secretSha256||'')&&object(w.launcherNative)||w.kind==='aglit-package-cd-installed-watcher-v1'&&w.version===1)&&w.hostname===require('node:os').hostname()&&w.uid===owner.uid&&w.launcherPid===owner.ppid&&Number.isSafeInteger(w.launcherPid)&&w.launcherPid>1&&typeof w.launcherBirth==='string'&&w.launcherBirth.length>0&&w.launcherBirth.length<=128&&w.configPath===config.control.path&&w.configSha256===config.control.sha256&&w.directory===root&&SOURCE.test(w.sourceCommit||'')&&Number.isSafeInteger(w.createdAt)&&w.createdAt>0&&sourcePredatesOccurrence(marker.control,owner),'Original installed watcher marker binding differs');
 exactPath(w.node);const probe=String.raw`import sys,json,runpy,subprocess,os
v=json.load(sys.stdin);n=runpy.run_path(sys.argv[1],run_name='readonly_installed_watcher_occurrences');w=v['marker'];child=n['occurrence'](v['child']['pid']);assert child==v['child']and child['ppid']==w['launcherPid']and child['uid']==w['uid']
parent=n['occurrence'](w['launcherPid']);assert parent['uid']==child['uid']
if w['version']==2:assert parent==w['launcherNative']
script=w['directory']+'/packages/pipeline-app/scripts/package-cd.cjs'
a,c=n['original_argv'](child['pid']);assert c==child and a==[w['node'],script,'--config',w['configPath'],'--watch']
a,p=n['original_argv'](parent['pid']);assert p==parent and len(a)==4 and a[1:]==[script,'--config',w['configPath']]and a[0].startswith('/')and os.path.realpath(a[0])==w['node']
b=subprocess.run(['/bin/ps','-p',str(parent['pid']),'-o','lstart='],capture_output=True,text=True,timeout=3);assert b.returncode==0 and not b.stderr and b.stdout.strip()==w['launcherBirth']
start=lambda o:int(o['startSeconds'])*1000+int(o['startMicroseconds'])/1000
assert start(parent)<=w['createdAt']<=start(child)
assert n['occurrence'](parent['pid'])==parent and n['occurrence'](child['pid'])==child
print(json.dumps({'parent':parent,'child':child}))`;
 const r=spawnSync('/usr/bin/python3',['-c',probe,path.join(__dirname,'package-output-native-custody.py')],{input:JSON.stringify({marker:w,child:owner}),encoding:'utf8',timeout:10000,maxBuffer:32768,stdio:['pipe','pipe','pipe'],env:{...Object.fromEntries(Object.entries(process.env).filter(([key])=>!['NODE_OPTIONS','NODE_PATH','PYTHONPATH','PYTHONHOME'].includes(key))),PYTHONDONTWRITEBYTECODE:'1',PYTHONNOUSERSITE:'1'}});
 need(!r.error&&!r.signal&&r.status===0&&!r.stderr,'Original installed watcher parent custody unavailable');const native=JSON.parse(r.stdout);strictKeys(native,['parent','child']);need(equal(native.child,owner)&&lifecycle.sameOccurrence(native.parent,lifecycle.occurrence(w.launcherPid)),'Installed watcher occurrence changed');
 const git=spawnSync('git',['--no-optional-locks','-c','core.fsmonitor=false','-C',root,'rev-parse','HEAD'],{encoding:'utf8',timeout:3000,maxBuffer:4096,stdio:['ignore','pipe','pipe'],env:{...process.env,GIT_NO_LAZY_FETCH:'1',GIT_OPTIONAL_LOCKS:'0',GIT_NO_REPLACE_OBJECTS:'1',GIT_TERMINAL_PROMPT:'0'}});
 need(!git.error&&!git.signal&&git.status===0&&!git.stderr&&git.stdout.trim()===w.sourceCommit,'Installed watcher source revision changed');
 need(sourcePredatesOccurrence(config.control,native.parent),'Installed watcher parent configuration changed after native start');
 controls.push({path:file,installedWatcherMarkerSha256:marker.control.sha256,originalInstalledWatcherOccurrence:owner,originalInstalledWatcherParentOccurrence:native.parent,nativeClosureInferred:false});
 return native.parent;
}
function nonPayloadRole(row,home,component,controls,references,owners=[],context){
 const role=row.invocationRole,watch=role?.kind==='package-cd-installed-watch';let profile=role&&NONPAYLOAD_ROLES[watch?'package-cd-bootstrap':role.kind];if(!profile)return false;
 // Select a reviewed metadata-only closure by its complete exact source bytes.
 if(role.kind==='package-cd-bootstrap'||watch){try{const entry=readControl(row.source,controls,{json:false,maximum:2*1024**2});profile=[profile,...readerPolicy.bootstrap].find(p=>{
   if(p.files['packages/pipeline-app/scripts/package-cd.cjs']!==entry.control.sha256)return false;
   // A full-source variant may name a file absent from a reviewed sparse
   // variant. Reject that candidate and continue checking exact closures.
   try{return Object.entries(p.files).every(([relative,sha])=>readControl(path.join(sourceRoot(row.source),relative),controls,{json:false,maximum:2*1024**2}).control.sha256===sha);}catch{return false;}
  });if(!profile)return false;}catch{return false;}}
 try{
  const root=sourceRoot(row.source),configPath=role.configPath||row.configPath;let owner;if(row.pid!==undefined){owner=owners.find(o=>o.pid===row.pid);need(owner&&owner.ppid===row.ppid,'Original selected role occurrence required');nativeInvocationUnchanged(row,owner);}exactPath(configPath);const c=readControl(configPath,controls);const v=c.value;let scopes;const inherited=[];
  if(role.kind==='package-cd-bootstrap'||watch){
   need(row.basename==='package-cd.cjs'&&role.configPath===configPath&&process.platform==='darwin'&&v.branch==='master'&&v.report?.key==='package-cd:agle','Unknown controller bootstrap role');const p=projectKnownAuthority('package-cd-config',v,{...c.control,cdCapturedProjected:true});need(p.complete,'Unknown controller configuration role');
   if(watch){const parent=installedWatcherBinding(row,owner,root,c,controls);for(const native of [parent,owner]){const selectors=captureReaderEnvironment(native,controls);for(const [key,p]of Object.entries(selectors))if(p!==null){need(key!=='AGLIT_PIPELINE_NATIVE_RECOVERY_SOURCE','Installed watcher native recovery requires separate source qualification');inherited.push(p);}}need(sourcePredatesOccurrence(c.control,owner),'Installed watcher loaded configuration changed after native start');controllerSourceControls(v,c.control,controls,references);}else if(!controllerSourceContexts.has(context)){if(owner)need(sourcePredatesOccurrence(c.control,owner),'Original bootstrap loaded configuration changed after native start');controllerSourceControls(v,c.control,controls,references);controls.push({path:row.source,originalBootstrapNativeOccurrence:owner??null,currentGenerationOwnershipClaim:false,loadedMetadataRoleOnly:true});}else if(owner&&controllerSourceContexts.has(context)&&!fs.existsSync(path.join(v.stateDirectory,'controllers/active.json'))){const admitted=controllerSourceContexts.get(context);need(equal(owner,admitted.originalLauncher)&&row.source===admitted.originalLauncherArgv[1],'Unreviewed idle source launcher');need(readControl(path.join(v.stateDirectory,'controllers/active.json'),controls,{optional:true})===null,'Idle source launcher active state changed');const current=readControl(path.join(v.stateDirectory,'controllers/selected.json'),controls);need(current.value.id!==admitted.originalGenerationId&&current.value.launcherPid===owner.pid&&current.value.directory===path.join(v.stateDirectory,'controllers/generations',current.value.id,'source'),'Idle source launcher successor changed');controls.push({path:current.control.path,originalIdleLauncherNativeOccurrence:owner,controllerSourceOnly:true,loadedSourceContractUnchanged:true});}else if(owner){const file=path.join(v.stateDirectory,'controllers/active.json'),active=readControl(file,controls);strictKeys(active.value,['version','id','hostname','uid','launcherPid','launcherBirth','configPath','configSha256','sourceCommit','previous','repository','common','createdAt','directory','closureSha256','node','secretSha256']);const g=active.value;need(g.version===1&&UUID.test(g.id)&&g.uid===owner.uid&&g.launcherPid===owner.pid&&g.configPath===configPath&&SHA.test(g.configSha256)&&SOURCE.test(g.sourceCommit)&&SOURCE.test(g.previous)&&SHA.test(g.closureSha256)&&SHA.test(g.secretSha256)&&g.common===path.join(g.repository,'.git')&&g.directory===path.join(v.stateDirectory,'controllers/generations',g.id,'source')&&Number.isSafeInteger(g.createdAt)&&g.createdAt>=Number(owner.startSeconds)*1000+Number(owner.startMicroseconds)/1000,'Original controller launcher/generation binding differs');const birth=spawnSync('/bin/ps',['-p',String(owner.pid),'-o','lstart='],{encoding:'utf8',timeout:3000,maxBuffer:4096,stdio:['ignore','pipe','pipe']});need(!birth.error&&!birth.signal&&birth.status===0&&!birth.stderr&&birth.stdout.trim()===g.launcherBirth,'Controller launcher native birth differs');for(const k of ['repository','common','node'])exactPath(g[k]);const selected=readControl(path.join(v.stateDirectory,'controllers/selected.json'),controls);need(equal(selected.value,Object.fromEntries(Object.entries(g).filter(([k])=>!['node','secretSha256'].includes(k)))),'Controller selected generation changed');controls.push({path:file,actualLauncherConfigSha256:g.configSha256,currentConfigSha256:c.control.sha256,originalLauncherNativeOccurrence:owner,roleDoesNotReadPackagePayloads:true});}
   scopes=(controllerSourceContexts.has(context)||captureDependencyContexts.has(context))?[...controllerSourceControls(v,c.control,controls,references),...v.targets.map(t=>t.directory)]:[v.stateDirectory,...v.targets.map(t=>t.directory)];if(captureDependencyContexts.has(context)){const build=require('../../packages/pipeline-app/scripts/package-cd-build-current.cjs');let journal;try{journal=build.createBuildJournal(v.stateDirectory,true);for(const target of v.targets){const current=build.context(v,target,journal);for(const source of new Set([target.directory,current.target.directory])){scopes.push(exactPath(source));captureDependencyGraphInputs(source,c.control,controls,references);}if(build.supported(v,target)){const closed=journal.closedDependencyCaptures(target.id,{beforeSequence:1});if(closed?.donorRequestId){const donor=path.join(v.stateDirectory,'build-attempts',target.id,closed.donorRequestId,'source');scopes.push(donor);captureDependencyGraphInputs(donor,c.control,controls,references);}}}}finally{journal?.close();}}scopes.push(root,configPath,...inherited);admitFiniteScopeRoutes(scopes,controls);
  }else{need(role.kind==='resource-inspector'&&row.basename==='pipeline-resource-inspector.cjs','Unknown inspector role');need(typeof v.stateDirectory==='string'&&typeof v.repo==='string','Original resource inspector configuration required');const {artifactRoot}=require('./pipeline-build-workspace.cjs');scopes=[v.stateDirectory,v.repo,path.join(artifactRoot(v),'jobs'),path.join(artifactRoot(v),'candidates'),v.releasePipelineDirectory||path.join(home,'Projects/aglit-ai-release-pipeline')];}
  for(const [relative,sha]of Object.entries(profile.files)){const source=sourceDigest(path.join(root,relative),sha,controls);need(owners.every(owner=>sourcePredatesOccurrence(source.control,owner)),'Nonpayload role source changed after native start');}
  for(const relative of profile.absent)need(readControl(path.join(root,relative),controls,{optional:true,json:false})===null,'Reviewed absent unreachable source changed');
  if(owner)nativeInvocationUnchanged(row,owner);const disjoint=fixedScope(scopes.map(exactPath),component,{...c.control,authorityKind:'verified-nonpayload-orchestration-role'},references);controls.push({path:row.source,reviewedInvocationRole:role.kind,sourceClosureSha256:hash(JSON.stringify(profile)),candidateInputScopeDisjoint:disjoint});return disjoint;
 }catch(error){controls.push({path:row.source,nonPayloadRoleUnqualified:true,role:role.kind,reason:String(error.message).slice(0,180)});return false;}
}
function expandedAppComponent(allocation,component){
 return allocation.outputs&&component.path===path.join(allocation.outputs.outputDirectory,'mac-arm64')&&component.id===hash('artifacts/mac-arm64');
}
function finiteInputComponent(context,component){
 const admitted=controllerSourceContexts.get(context);
 return expandedAppComponent(context,component)||captureDependencyComponent(context,component)||Boolean(admitted&&admitted.component.id===component.id&&admitted.component.path===component.path);
}
// Only original sealed normal-package ZIP/DMG file roles may use an
// archive certificate. No Host directory, VM bundle or sidecar is included.
function packageArchiveComponent(a,c){
 if(a?.kind!=='aglit-normal-package-output-allocation-v1'||a.version!==1||a.platform!=='mac'||!['desktop-app','host-app'].includes(a.packageName)||!UUID.test(a.id||'')||!UUID.test(a.outputSuffix||'')||typeof a.artifactRoot!=='string'||!path.isAbsolute(a.artifactRoot)||path.normalize(a.artifactRoot)!==a.artifactRoot||!a.outputs)return false;
 const name=path.basename(c.path),suffix=path.extname(name);
 return ['.zip','.dmg'].includes(suffix)&&name.length<=255&&!name.startsWith('.')&&a.parent===path.join(a.artifactRoot,'native-packages')&&a.payloadRoot===path.join(a.parent,'github-build-'+a.outputSuffix)&&a.outputs.outputDirectory===path.join(a.payloadRoot,'artifacts')&&path.dirname(c.path)===a.outputs.outputDirectory&&c.id===hash('artifacts/'+name);
}
function certifiedArchiveInputRole(profile,a,c){return packageArchiveComponent(a,c)&&profile?.archiveInputScope==='canonical-and-explicit-inputs-v1';}
function finiteComponentClaims(a,c){return captureDependencyComponent(a,c)?{expandedAppCandidateOnly:false,captureDependenciesOnly:true}:controllerSourceContexts.has(a)?{expandedAppCandidateOnly:false,controllerSourceOnly:true}:packageArchiveComponent(a,c)?{expandedAppCandidateOnly:false,archiveCandidateOnly:true,archiveInputScope:'canonical-and-explicit-inputs-v1',explicitDeltaInputsStillRequired:true}:{expandedAppCandidateOnly:true};}
function normalMacArchiveTarget(target){
 return (target.buildScript??'build')==='build'&&['all','inputs'].includes(target.rootScriptScope??'all')&&Array.isArray(target.stages)&&target.stages.length>0&&target.stages.length<=4&&new Set(target.stages).size===target.stages.length&&target.stages.every(v=>['canary','verify-canary','default','verify-production'].includes(v));
}
function controllerSourceControls(config,control,controls,references){
 const pool=path.join(exactPath(config.stateDirectory),'controllers');
 const scopes=[path.join(config.stateDirectory,'runner-lock.sqlite'),path.join(config.stateDirectory,'build-current.sqlite'),path.join(config.stateDirectory,'package-dispatch/journal.sqlite'),path.join(pool,'launcher.sqlite')];
 for(const name of ['active.json','selected.json']){
  const c=readControl(path.join(pool,name),controls,{optional:true});if(!c)continue;const g=c.value;
  strictKeys(g,['version','id','hostname','uid','launcherPid','launcherBirth','configPath','configSha256','sourceCommit','repository','common','createdAt','directory','closureSha256',...(name==='active.json'?['node','secretSha256']:[])],['previous']);
  need(g.version===1&&UUID.test(g.id||'')&&SOURCE.test(g.sourceCommit||'')&&g.configPath===control.path&&g.directory===path.join(pool,'generations',g.id,'source')&&g.uid===process.getuid()&&g.hostname===require('node:os').hostname()&&Number.isSafeInteger(g.launcherPid)&&g.launcherPid>1&&typeof g.launcherBirth==='string'&&g.launcherBirth.length>0&&g.launcherBirth.length<=128&&SHA.test(g.configSha256||'')&&SHA.test(g.closureSha256||'')&&Number.isSafeInteger(g.createdAt)&&g.createdAt>=0&&(g.previous===undefined||SOURCE.test(g.previous)),'Unknown selected controller source authority');
  exactPath(g.repository);exactPath(g.common);need(g.common===path.join(g.repository,'.git'),'Unknown selected controller repository');if(name==='active.json'){exactPath(g.node);need(SHA.test(g.secretSha256||''),'Unknown active controller source custody');}scopes.push(g.directory);
  ref(references,{...c.control,authorityKind:'package-cd-controller-source-selector'},name==='active.json'?'active-controller-source':'future-controller-source',g.directory,{generationId:g.id,sourceSha:g.sourceCommit});
 }
 return scopes;
}

function finitePipelineScopes(config,home,root){
 const {artifactRoot}=require('./pipeline-build-workspace.cjs'),pool=artifactRoot(config),state=exactPath(config.stateDirectory),pipeline=exactPath(config.releasePipelineDirectory||path.join(home,'Projects/aglit-ai-release-pipeline'));
 const scopes=[root,state,exactPath(config.repo),pipeline,path.join(pool,'jobs'),path.join(pool,'candidates'),path.join(state,'candidates'),path.join(path.dirname(state),'pipeline-sources'),path.join(path.dirname(state),'builds/pipeline/jobs')];
 // These are source/compiler/data-tool roots in the reviewed action envelope.
 for(const k of ['runnerDependencyRoot','compilerDependencyRoot','modelProxyCompilerRoot'])if(config[k]!==undefined)scopes.push(exactPath(config[k]));
 return [...new Set(scopes)];
}
function admitFiniteScopeRoutes(scopes,controls){
 for(const scope of scopes){files.canonical(scope);const resolved=resolveReference(scope,controls,controls.budget?.deadline??Date.now()+30000);need(resolved===scope,'Finite input scope alias protected');}
}
function verifyFiniteSource(root,profile,controls,owners){
 for(const [relative,expected]of Object.entries(profile.files)){
  const c=sourceDigest(path.join(root,relative),expected,controls);
  need(owners.every(owner=>sourcePredatesOccurrence(c.control,owner)),'Finite reader source changed after native start');
 }
 for(const relative of profile.absent||[])need(readControl(path.join(root,relative),controls,{optional:true,json:false})===null,'Finite reader absent source changed');
}
function projectNativeRecoveryRole(root,profile,config,controls,references,base){
 const directory=path.join(exactPath(config.stateDirectory),'native-recovery');files.canonical(directory);
 let before;try{before=fs.lstatSync(directory,{bigint:true});}catch(error){if(error.code==='ENOENT'){controls.push({path:directory,absentRecoveryNamespace:true,verifiedFutureSource:profile.sourceCommit});return;}throw error;}
 need(before.isDirectory()&&before.uid===BigInt(process.getuid())&&!(before.mode&0o077n),'Private original recovery namespace required');
 const fd=fs.openSync(directory,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_DIRECTORY);
 try{
  need(equal(stamp(before),stamp(fs.fstatSync(fd,{bigint:true}))),'Recovery namespace changed opening');const names=fs.readdirSync(directory).sort();need(names.length<=1024&&!names.includes('claim.lock'),'Recovery namespace busy or unbounded');const jobs=names.filter(n=>UUID.test(n.slice(0,-5))&&n.endsWith('.json'));need(jobs.length<=100,'Recovery original job bound exceeded');
  const schema=readControl(path.join(root,profile.jobSchema),controls).value;
  for(const name of jobs){const c=readControl(path.join(directory,name),controls,{maximum:65536});need(!(BigInt(c.control.native[2])&0o077n),'Private original recovery job required');validateInputSchema(c.value,schema,schema);need(c.value.id===name.slice(0,-5),'Original recovery job namespace differs');
   // verifyJob() rejects any source tuple other than the installed source
   // before worker/listener dispatch. Historical records still retain paths.
   exactPath(c.value.sourceRoot);ref(references,{...c.control,authorityKind:'native-recovery-original-job'},'declared-native-recovery-source',c.value.sourceRoot,{sourceSha:c.value.source});
   if(c.value.source===profile.sourceCommit)need(c.value.sourceRoot===root,'Original recovery source owner differs');
   controls.push({path:c.control.path,nativeRecoveryJob:{id:c.value.id,state:c.value.state,source:c.value.source,sourceRoot:c.value.sourceRoot,executableByInstalledSource:c.value.source===profile.sourceCommit,installedSource:profile.sourceCommit,workerClosedClaim:false}});
  }
  need(equal(names,fs.readdirSync(directory).sort())&&equal(stamp(before),stamp(fs.fstatSync(fd,{bigint:true})))&&equal(stamp(before),stamp(fs.lstatSync(directory,{bigint:true}))),'Recovery namespace changed during projection');controls.push({path:directory,native:stamp(before),nativeRecoveryEntries:names,originalJobs:jobs.length,sourceBoundBeforeSpawnClaim:true});
 }finally{fs.closeSync(fd);}
}
function finiteProxyRole(row,home,component,allocation,controls,references,owners=[]){
 if(!(finiteInputComponent(allocation,component)||packageArchiveComponent(allocation,component))||row.invocationRole?.kind!=='pipeline-private-proxy')return false;
 try{
  const root=sourceRoot(row.source),entry=readControl(row.source,controls,{json:false,maximum:2*1024**2}),profile=readerPolicy.proxy.find(p=>p.files[path.relative(root,row.source)]===entry.control.sha256);need(profile,'Unknown native proxy source role');need(finiteInputComponent(allocation,component)||certifiedArchiveInputRole(profile,allocation,component),'Proxy archive input envelope is not certified');let owner;
  if(row.pid!==undefined){owner=owners.find(o=>o.pid===row.pid);need(owner&&owner.ppid===row.ppid,'Original native proxy occurrence required');nativeInvocationUnchanged(row,owner);}
  const c=readControl(exactPath(row.configPath),controls),config=c.value,selectors=row.environmentSelectors;strictKeys(selectors,['AGLIT_RELEASE_DIR','AGLIT_DEPLOY_WORK_DIR','AGLIT_PIPELINE_NATIVE_RECOVERY_SOURCE','AGLIT_REMOTE_ACCESS_SOURCE_DIST_DIR','AGLIT_REMOTE_ACCESS_DIST_DIR','AGLIT_PIPELINE_RUNNER_CONFIG']);need(Object.values(selectors).every(v=>v===null||typeof v==='string'&&v.length<=4096&&!/[\x00-\x1f\x7f]/.test(v)),'Unknown native proxy path selector');
  need((selectors.AGLIT_PIPELINE_RUNNER_CONFIG||path.join(home,'.aglit-ai/pipeline/config.json'))===row.configPath,'Actual proxy config selector differs from original registration');const registration=row.selectedRegistration;need(registration&&registration.label==='ai.aglit.pipeline.proxy'&&typeof registration.registered==='boolean','Original proxy registration required');if(registration.pid!==null)need(owners.some(o=>o.pid===registration.pid&&lifecycle.sameOccurrence(o,lifecycle.occurrence(o.pid))),'Original proxy registration/owner differs');verifyFiniteSource(root,profile,controls,owners);const scopes=finitePipelineScopes(config,home,root);for(const key of ['AGLIT_RELEASE_DIR','AGLIT_DEPLOY_WORK_DIR','AGLIT_REMOTE_ACCESS_SOURCE_DIST_DIR','AGLIT_REMOTE_ACCESS_DIST_DIR','AGLIT_PIPELINE_RUNNER_CONFIG']){const value=selectors[key],useTrim=key.startsWith('AGLIT_REMOTE_ACCESS_');if(value!==null&&(useTrim?value.trim():value)!=='')scopes.push(exactPath(useTrim?value.trim():value));}
  const recovery=selectors.AGLIT_PIPELINE_NATIVE_RECOVERY_SOURCE;need(recovery===null||recovery===''||recovery===root,'Unreviewed dynamically selected native recovery source');if(recovery===root)projectNativeRecoveryRole(root,profile,config,controls,references,c.control);
  admitFiniteScopeRoutes(scopes,controls);const disjoint=fixedScope(scopes,component,{...c.control,authorityKind:'verified-native-proxy-public-api-input-role'},references);if(owner)nativeInvocationUnchanged(row,owner);
  controls.push({path:row.source,verifiedFiniteReaderRole:'pipeline-private-proxy',sourceClosureSha256:hash(JSON.stringify(profile)),entrypointSha256:entry.control.sha256,configurationPath:row.configPath,configurationSha256:c.control.sha256,environmentSelectors:selectors,actualOccurrences:owners,loadedCurrentConfigClaim:false,originalRecoveryJobSourceGuard:recovery===root,...finiteComponentClaims(allocation,component),candidateInputScopeDisjoint:disjoint});return disjoint;
 }catch(error){controls.push({path:row.source,finiteReaderRoleUnqualified:true,role:'pipeline-private-proxy',reason:String(error.message).slice(0,180)});return false;}
}

function refreshFiniteRunner(row,home,allocation,controls){
 need(row.invocationRole?.kind==='pipeline-runner','Only original runner observation may refresh');const root=sourceRoot(row.source),original=row.nativeOccurrence;
 if(original){const now=lifecycle.nativeSnapshot();if(now.rows.some(p=>p.pid===original.pid))need(!lifecycle.sameOccurrence(original,lifecycle.occurrence(original.pid,now)),'Original runner is still present; observation cannot be replaced');}
 const count=controls.budget.runnerRefreshes??0;need(count<2,'Bounded runner observation refresh exhausted');controls.budget.runnerRefreshes=count+1;
 const fresh=selectedContexts(home,allocation.artifactRoot);need(!fresh.unknownReaders.length&&fresh.controls.some(c=>c.selectedNativeInventory?.completeAllUserPsEnumeration===true&&c.selectedNativeInventory.unknownNativeRows===0),'Fresh complete runner argument inventory required');
 const configured=fresh.selectedSourceScripts.filter(r=>r.source===row.source&&r.invocationRole?.kind==='pipeline-runner'&&r.invocationRole.mode===row.invocationRole.mode&&r.configPath===row.configPath);need(configured.length===1,'Original future runner route changed');const selected=configured[0],oldControl=controls.find(c=>c.path===selected.selectedBy&&c.native&&c.sha256),newControl=fresh.controls.find(c=>c.path===selected.selectedBy&&c.native&&c.sha256);need(oldControl&&newControl&&equal(oldControl,newControl),'Original runner LaunchAgent bytes/native identity changed');
 const current=fresh.nativeReaderScripts.filter(r=>sourceRoot(r.source)===root),owners=[];for(const r of current){need(r.source===row.source&&r.invocationRole?.kind==='pipeline-runner'&&['commands','listen-builds','watch'].includes(r.invocationRole.mode)&&r.configPath===row.configPath,'Unqualified current runner child/role');const actual=lifecycle.occurrence(r.pid);need(lifecycle.sameOccurrence(actual,r.nativeOccurrence),'Replacement runner occurrence changed');owners.push(actual);}
 const registered=selected.selectedRegistration;need(registered&&registered.registered===true,'Original runner registration unavailable');if(registered.pid!==null)need(owners.some(o=>o.pid===registered.pid),'Original runner registered PID lacks fresh argument/occurrence proof');else if(!owners.length)need(['spawn scheduled','not running'].includes(registered.state),'Original installed future runner spawn state unavailable');
 if(row.pid!==undefined&&original)need(!owners.some(o=>lifecycle.sameOccurrence(o,original)),'Original occurrence was not naturally replaced');
 controls.push(...fresh.controls.filter(c=>c.path===selected.selectedBy||c.selectedNativeInventory));controls.push({path:row.source,runnerObserverRefresh:{originalOccurrence:original??null,currentOccurrences:owners,selectedRegistration:registered,futureOnly:owners.length===0,sourceRouteChanged:false,processClosureInferred:false}});
 return {row:selected,owners};
}

function finiteReaderRole(row,home,component,allocation,controls,references,owners=[]){
 if(!(finiteInputComponent(allocation,component)||packageArchiveComponent(allocation,component))||!['pipeline-runner','pipeline-device-service'].includes(row.invocationRole?.kind))return false;
 let role=row.invocationRole;
 try{
  if(role.kind==='pipeline-runner'&&(row.pid!==undefined&&!owners.some(o=>o.pid===row.pid)||row.pid===undefined&&row.selectedRegistration?.pid!==null&&!owners.some(o=>o.pid===row.selectedRegistration?.pid))){const refreshed=refreshFiniteRunner(row,home,allocation,controls);row=refreshed.row;owners=refreshed.owners;role=row.invocationRole;}
  const root=sourceRoot(row.source),entry=readControl(row.source,controls,{json:false,maximum:2*1024**2}),relative=path.relative(root,row.source),profiles=role.kind==='pipeline-runner'?readerPolicy.runner:readerPolicy.service;
  const profile=profiles.find(p=>p.files[relative]===entry.control.sha256&&(!p.modes||p.modes.includes(role.mode)));need(profile,'Unreviewed finite reader source/mode');need(finiteInputComponent(allocation,component)||certifiedArchiveInputRole(profile,allocation,component),'Finite archive input envelope is not certified');
  let owner;if(row.pid!==undefined){owner=owners.find(o=>o.pid===row.pid);need(owner&&owner.ppid===row.ppid,'Original finite reader occurrence required');nativeInvocationUnchanged(row,owner);}if(role.kind==='pipeline-runner'&&row.pid===undefined){const registration=row.selectedRegistration;need(registration&&registration.registered===true&&controls.some(c=>c.selectedNativeInventory?.completeAllUserPsEnumeration===true&&c.selectedNativeInventory.unknownNativeRows===0),'Complete original future-runner native/registration inspection required');if(registration.pid!==null)need(owners.some(o=>o.pid===registration.pid&&lifecycle.sameOccurrence(o,lifecycle.occurrence(o.pid))),'Registered runner owner not bound to current occurrence');else if(!owners.length)need(['spawn scheduled','not running'].includes(registration.state),'Original installed future runner idle state unavailable');}
  const config=readControl(exactPath(row.configPath),controls),v=config.value;need(typeof v.repo==='string'&&typeof v.stateDirectory==='string','Original finite reader config required');
  verifyFiniteSource(root,profile,controls,owners);
  if(role.kind==='pipeline-device-service'){
   const binding=controls.find(c=>c.originalLocalPipelineBinding?.entrypoint===row.source)?.originalLocalPipelineBinding;
   need(binding&&binding.entrypointSha256===entry.control.sha256&&binding.engineSource===profile.engineSource&&binding.engineSha256===profile.engineSha256&&binding.installedSource===profile.engineSource&&binding.engineRoot===root&&binding.configurationPath===row.configPath,'Original service/active engine finite role not established');
   need(owners.some(current=>lifecycle.sameOccurrence(current,binding.owner))&&lifecycle.sameOccurrence(binding.owner,lifecycle.occurrence(binding.owner.pid)),'Actual selected service occurrence differs');
  }
  const scopes=finitePipelineScopes(v,home,root);admitFiniteScopeRoutes(scopes,controls);const disjoint=fixedScope(scopes,component,{...config.control,authorityKind:'verified-finite-pipeline-reader'},references);
  if(owner)nativeInvocationUnchanged(row,owner);
  controls.push({path:row.source,verifiedFiniteReaderRole:role.kind,mode:role.mode??null,sourceClosureSha256:hash(JSON.stringify(profile)),entrypointSha256:entry.control.sha256,configurationPath:row.configPath,configurationSha256:config.control.sha256,actualOccurrences:owners,configuredFutureSourceOnly:owners.length===0,selectedRegistration:row.selectedRegistration??null,loadedCurrentConfigClaim:false,freshPayloadChildrenReloadConfig:role.kind==='pipeline-runner',...finiteComponentClaims(allocation,component),candidateInputScopeDisjoint:disjoint});
  return disjoint;
 }catch(error){
  if(role.kind==='pipeline-runner'&&/occurrence|required|Registered runner owner|Selected native invocation/.test(String(error.message))&&(controls.budget.runnerRefreshes??0)<2){try{const refreshed=refreshFiniteRunner(row,home,allocation,controls);return finiteReaderRole(refreshed.row,home,component,allocation,controls,references,refreshed.owners);}catch{}}
  controls.push({path:row.source,finiteReaderRoleUnqualified:true,role:role.kind,reason:String(error.message).slice(0,180)});return false;}

}

// These reviewed versions retain Mac ZIP first-read admission and imports.
// Cohort and Windows verification differences do not change archive/source
// custody scopes and do not establish rollout or validation acceptance.
const REVIEWED_MAC_COHORT_SOURCES=Object.freeze(['68b0e1801e66e1ee1a99aaf65709f8d26a47028f3db30820e068b5aa33f4f563','da76d506bca50096b2e466ac5dac627ea5e0b00fb755a54b1f008259f47f2628','92ba65ba5ae4acc43ebbd7a8dc76021ec55722493406aeac35c2a08ca0c1c5fd','e56649a4bf65fa313168b219deaefddce525daa2326044e2e9ab8649236d838b']);
const REVIEWED_MAC_COHORT_HELPER='90a67a075c44f6e8d149a644e989976fcd9f7c1e1805ba729cfaa1edb0c8418b';
// These exact helpers retain every first-byte registration/closure function.
// The successor only recovers an absent owner's admission metadata; it does
// not close reader records or adopt a live/malformed legacy scope.
const REVIEWED_ADMISSION_HELPERS=Object.freeze([REVIEWED_MAC_COHORT_HELPER,'d0279054fe30119bc2d5893cbdf2e99f69306fd7a12f2f93e2e63e47aa121a10']);
function sameInputAdmissionHelper(actual,own){return actual===own||REVIEWED_ADMISSION_HELPERS.includes(actual)&&REVIEWED_ADMISSION_HELPERS.includes(own);}
function reviewedMacCohortInputCompatible(expected,actualSha256,platform,helperSha256){
 return platform==='mac'&&expected?.adopted===true&&expected.consumer==='public-cohort-zip-input'&&REVIEWED_MAC_COHORT_SOURCES.includes(expected.sourceSha256)&&REVIEWED_MAC_COHORT_SOURCES.includes(actualSha256)&&REVIEWED_ADMISSION_HELPERS.includes(helperSha256);
}
// Exact old seven-reader registrations retain the same first-byte admission
// boundary. This does not equate publication/Host validation or adopt the three
// later native-input readers in that old helper.
const REVIEWED_LEGACY_MAC_INPUT_ADMISSIONS=Object.freeze({
 'github-existing-publication-input':Object.freeze({expected:'bd221c4dbba6adb33a046d8856ea3faafcb6f96d51a47fb19e4166d5a5635537',foreign:'bbbd93afb09e0119992a9e4becdf07b47c8ab98dba5867af7476769e8524680f'}),
 'github-publication-input':Object.freeze({expected:'1827392e44fcaa1f8ad1abd8c72b18f0e07e9c3e857ec9f9b74f02ce67eaa1cc',foreign:'fc7a11eef633326dec45c0d8a5f0b08ddf26d314e8195d00f824330f8e285256'}),
 'public-cohort-zip-input':Object.freeze({expected:'e56649a4bf65fa313168b219deaefddce525daa2326044e2e9ab8649236d838b',foreign:'af2c3346e2f731abc1c319af52d442f16c6b0fd4bd3be10737e271ea4722a6f2'}),
});
const REVIEWED_LEGACY_SEVEN_READER_HELPER='5b302f9715249d67c68303f8772f9e0ab7fa8f0bf12634f055192cf0add08e49';
function reviewedMacInputAdmissionCompatible(expected,actualSha256,platform,helperSha256,ownHelperSha256){
 const profile=REVIEWED_LEGACY_MAC_INPUT_ADMISSIONS[expected?.consumer];
 return platform==='mac'&&expected?.adopted===true&&profile!==undefined&&expected.sourceSha256===profile.expected&&actualSha256===profile.foreign&&helperSha256===REVIEWED_LEGACY_SEVEN_READER_HELPER&&REVIEWED_ADMISSION_HELPERS.includes(ownHelperSha256);
}
// Private exact stage-copy incident compatibility: Root's reviewed failure cleanup adds no input selector.
const FAILED_STAGE_INPUT_COMPAT=Object.freeze({
 'github-existing-publication-input':Object.freeze(['266901c460a8f6ec1d2ded986c9ca8d0c0c070174f7d3c4d0ab76d692c896d04','b022dd915bfef4b473129a7ddc4fa6814e68b22d8a2309c8c43240405c3d1c95']),
 'github-publication-input':Object.freeze(['1827392e44fcaa1f8ad1abd8c72b18f0e07e9c3e857ec9f9b74f02ce67eaa1cc','7e6a7f375590469cc12e800eeea0fd6adf5cd43c4b546b81155e8e40cfe347b2'])
});
function failedStageInputCompatible(expected,actualSha256,platform,helperSha256,ownHelperSha256){const p=FAILED_STAGE_INPUT_COMPAT[expected?.consumer];return platform==='mac'&&expected?.adopted===true&&Boolean(p)&&p.includes(expected.sourceSha256)&&p.includes(actualSha256)&&REVIEWED_ADMISSION_HELPERS.includes(helperSha256)&&sameInputAdmissionHelper(helperSha256,ownHelperSha256);}
// Branding inspection and platform publication ownership differ; these exact
// publishers retain the same first-byte package-output-use admission/selectors.
const REVIEWED_ICON_INSPECTION_PUBLISHERS=Object.freeze(['2a56fb7a3756c43026a1eec23c3a3829bd43cc59f5a705377f1cf675660709f2','7b3eed5298b9316e8625565246f22ae4a564fab8b2ffd546b19e8889ecfa33d7','46f1778ec1f1567c683f17b69fabdc6a04fc766626bd664a6556a2ed09800143','73694c8ff272f09663ab64dc9aac9738f75390ad009ec1ab2275fd0125b4751f','ae09c1f480c97e477541e4387c36c72fced7b5365648d577811866a8ac537319','12a4e257437421e2fc4e08d07764a91debd28fc8cf77ef235732996878b501d7']);
// The successor adds build:mac-app-store in setting(); admit/add/verify/close
// are byte-identical. This is input custody compatibility, not build approval.
// Stable tools-cache preparation leaves admit/add/verify/close input custody unchanged.
const REVIEWED_HOST_NATIVE_INPUT_SOURCES=Object.freeze(['733afcd883b07fea2e119ea30abf2a814d760d8cb314e012e6cf51f93ae76d52','5601d43c164c454ce539fcdbc90ebf26819da216d9bd0c94954971d0e4cf355c','e5d5c4e3a44329515796403f674b7b7bea67f8fc55ec98ecbe37fa575ed3ffc5']);
function reviewedHostNativeInputCompatible(expected,actualSha256,helperSha256,ownHelperSha256){return expected?.adopted===true&&['host-native-input-contract','host-cd-native-input'].includes(expected.consumer)&&REVIEWED_HOST_NATIVE_INPUT_SOURCES.includes(expected.sourceSha256)&&REVIEWED_HOST_NATIVE_INPUT_SOURCES.includes(actualSha256)&&REVIEWED_ADMISSION_HELPERS.includes(helperSha256)&&sameInputAdmissionHelper(helperSha256,ownHelperSha256);}
// Only the bootstrap request password pattern differs. The nativeManifest and
// compilation definitions used to project selected input paths are identical.
const REVIEWED_VENDOR_BOOTSTRAP_INPUT_SCHEMA=Object.freeze({relative:'scripts/vm/mac/customer-vendor-bootstrap.schema.json',expected:'cace91b78989b2cf77ca58e07470f110b0c49d6cb89b19618040aee822424819',actual:'3b4c0587046a733eaf7b2e86a8b0d3e2d16294d876baf423c8fced3b9399da63'});
function compatibleSourceReader(root,expected,control,controls,platform,owners=[]){
 // The retained producer differs only in the Windows OAuth-proxy preparation
 // condition. Mac first-byte input admission and path selectors are identical.
 // This establishes input custody only, never build or publication acceptance.
 const macProducerHashes=['6a55b76b9a265f6e4d5dda406b7b79f357adf6a90ea4b0142b981d79a4c576a0','52f9d730e355a29176fe3a5a97b9ebde5e8ab6b8b542423b9985f4cf0ad459ff'];
 if(platform==='mac'&&expected?.adopted===true&&expected.consumer==='host-native-input-contract'&&expected.relative==='scripts/deploy/pipeline-host-producer.cjs'&&control.path===path.join(root,expected.relative)&&macProducerHashes.includes(expected.sourceSha256)&&macProducerHashes.includes(control.sha256)){
  const helper=readControl(path.join(root,'scripts/deploy/package-output-use.cjs'),controls,{json:false,maximum:2*1024**2}),ownHelper=readControl(path.join(__dirname,'package-output-use.cjs'),controls,{json:false,maximum:2*1024**2});
  if(!REVIEWED_ADMISSION_HELPERS.includes(helper.control.sha256)||!sameInputAdmissionHelper(helper.control.sha256,ownHelper.control.sha256)||owners.some(owner=>!sourcePredatesOccurrence(helper.control,owner)||!lifecycle.sameOccurrence(owner,lifecycle.occurrence(owner.pid))))return false;
  controls.push({path:control.path,reviewedMacProducerInputCompatibility:{consumer:expected.consumer,expectedSourceSha256:expected.sourceSha256,actualSourceSha256:control.sha256,helperSha256:helper.control.sha256,platform:'mac',inputScopeOnly:true,publicationSuccessClaim:false}});return true;
 }

 if(platform==='mac'&&expected?.adopted===true&&expected.consumer==='host-native-input-contract'&&expected.relative===REVIEWED_VENDOR_BOOTSTRAP_INPUT_SCHEMA.relative&&control.path===path.join(root,REVIEWED_VENDOR_BOOTSTRAP_INPUT_SCHEMA.relative)&&expected.sourceSha256===REVIEWED_VENDOR_BOOTSTRAP_INPUT_SCHEMA.expected&&control.sha256===REVIEWED_VENDOR_BOOTSTRAP_INPUT_SCHEMA.actual){
  const helper=readControl(path.join(root,'scripts/deploy/package-output-use.cjs'),controls,{json:false,maximum:2*1024**2}),ownHelper=readControl(path.join(__dirname,'package-output-use.cjs'),controls,{json:false,maximum:2*1024**2});
  if(!REVIEWED_ADMISSION_HELPERS.includes(helper.control.sha256)||!sameInputAdmissionHelper(helper.control.sha256,ownHelper.control.sha256)||owners.some(owner=>!sourcePredatesOccurrence(helper.control,owner)||!lifecycle.sameOccurrence(owner,lifecycle.occurrence(owner.pid))))return false;
  controls.push({path:control.path,reviewedHostInputSchemaCompatibility:{consumer:expected.consumer,relative:expected.relative,expectedSourceSha256:expected.sourceSha256,actualSourceSha256:control.sha256,helperSha256:helper.control.sha256,platform:'mac',inputScopeOnly:true,passwordValidationApprovalClaim:false,authenticationApprovalClaim:false,publicationSuccessClaim:false,currentOccurrences:owners}});return true;
 }
 if(platform==='mac'&&expected?.consumer==='host-native-input-contract'&&REVIEWED_HOST_NATIVE_INPUT_SOURCES.includes(expected.sourceSha256)&&REVIEWED_HOST_NATIVE_INPUT_SOURCES.includes(control.sha256)){
  const helper=readControl(path.join(root,'scripts/deploy/package-output-use.cjs'),controls,{json:false,maximum:2*1024**2}),ownHelper=readControl(path.join(__dirname,'package-output-use.cjs'),controls,{json:false,maximum:2*1024**2});
  if(!reviewedHostNativeInputCompatible(expected,control.sha256,helper.control.sha256,ownHelper.control.sha256)||owners.some(owner=>!sourcePredatesOccurrence(helper.control,owner)||!lifecycle.sameOccurrence(owner,lifecycle.occurrence(owner.pid))))return false;
  controls.push({path:control.path,reviewedHostNativeInputCompatibility:{consumer:expected.consumer,expectedSourceSha256:expected.sourceSha256,actualSourceSha256:control.sha256,helperSha256:helper.control.sha256,inputScopeOnly:true,buildApprovalClaim:false}});return true;
 }
 if(platform==='mac'&&expected?.adopted===true&&expected.consumer==='github-existing-publication-input'&&REVIEWED_ICON_INSPECTION_PUBLISHERS.includes(expected.sourceSha256)&&REVIEWED_ICON_INSPECTION_PUBLISHERS.includes(control.sha256)){
  const helper=readControl(path.join(root,'scripts/deploy/package-output-use.cjs'),controls,{json:false,maximum:2*1024**2}),ownHelper=readControl(path.join(__dirname,'package-output-use.cjs'),controls,{json:false,maximum:2*1024**2});
  if(!REVIEWED_ADMISSION_HELPERS.includes(helper.control.sha256)||!sameInputAdmissionHelper(helper.control.sha256,ownHelper.control.sha256)||owners.some(owner=>!sourcePredatesOccurrence(helper.control,owner)||!lifecycle.sameOccurrence(owner,lifecycle.occurrence(owner.pid))))return false;
  controls.push({path:control.path,reviewedSourceInspectionInputCompatibility:{consumer:expected.consumer,expectedSourceSha256:expected.sourceSha256,actualSourceSha256:control.sha256,helperSha256:helper.control.sha256,platform:'mac',inputScopeOnly:true,publicationSuccessClaim:false}});return true;
 }
 if(platform==='mac'&&expected?.adopted===true&&FAILED_STAGE_INPUT_COMPAT[expected.consumer]?.includes(expected.sourceSha256)&&FAILED_STAGE_INPUT_COMPAT[expected.consumer].includes(control.sha256)){
  const helper=readControl(path.join(root,'scripts/deploy/package-output-use.cjs'),controls,{json:false,maximum:2*1024**2}),ownHelper=readControl(path.join(__dirname,'package-output-use.cjs'),controls,{json:false,maximum:2*1024**2});
  if(!failedStageInputCompatible(expected,control.sha256,platform,helper.control.sha256,ownHelper.control.sha256)||owners.some(owner=>!sourcePredatesOccurrence(helper.control,owner)||!lifecycle.sameOccurrence(owner,lifecycle.occurrence(owner.pid))))return false;
  controls.push({path:control.path,reviewedFailedStageInputCompatibility:{consumer:expected.consumer,expectedSourceSha256:expected.sourceSha256,actualSourceSha256:control.sha256,helperSha256:helper.control.sha256,platform:'mac',inputScopeOnly:true,publicationSuccessClaim:false,currentOccurrences:owners}});return true;
 }
 if(expected.adopted===true&&control.sha256===expected.sourceSha256)return true;
 const legacy=REVIEWED_LEGACY_MAC_INPUT_ADMISSIONS[expected.consumer];
 const legacyCandidate=platform==='mac'&&expected.adopted===true&&legacy!==undefined&&expected.sourceSha256===legacy.expected&&control.sha256===legacy.foreign;
 const cohortCandidate=platform==='mac'&&expected.consumer==='public-cohort-zip-input'&&REVIEWED_MAC_COHORT_SOURCES.includes(control.sha256)&&REVIEWED_MAC_COHORT_SOURCES.includes(expected.sourceSha256);
 if(!legacyCandidate&&!cohortCandidate)return false;
 const helper=readControl(path.join(root,'scripts/deploy/package-output-use.cjs'),controls,{json:false,maximum:2*1024**2}),ownHelper=readControl(path.join(__dirname,'package-output-use.cjs'),controls,{json:false,maximum:2*1024**2});
 if(legacyCandidate){
  if(!reviewedMacInputAdmissionCompatible(expected,control.sha256,platform,helper.control.sha256,ownHelper.control.sha256)||owners.some(owner=>!sourcePredatesOccurrence(helper.control,owner)||!lifecycle.sameOccurrence(owner,lifecycle.occurrence(owner.pid))))return false;
  controls.push({path:control.path,reviewedMacInputAdmissionCompatibility:{consumer:expected.consumer,expectedSourceSha256:expected.sourceSha256,actualSourceSha256:control.sha256,helperSha256:helper.control.sha256,ownHelperSha256:ownHelper.control.sha256,platform:'mac',inputAdmissionScopeOnly:true,validationEquivalenceClaim:false,legacyNativeInputReadersAdopted:false,currentOccurrences:owners,configuredFutureSourceOnly:owners.length===0}});return true;
 }
 if(!reviewedMacCohortInputCompatible(expected,control.sha256,platform,helper.control.sha256)||!sameInputAdmissionHelper(helper.control.sha256,ownHelper.control.sha256))return false;
 controls.push({path:control.path,reviewedMacCohortInputCompatibility:{consumer:expected.consumer,expectedSourceSha256:expected.sourceSha256,actualSourceSha256:control.sha256,helperSha256:helper.control.sha256,platform:'mac',windowsCompatibilityClaim:false}});return true;
}
function inspectSourceReaders(root,adoption,controls,unknownReaders,owners=[],platform){
 exactPath(root);
 for(const expected of adoption){const filename=expected.relative?path.join(root,expected.relative):path.join(root,'scripts/deploy',path.basename(expected.file));
  try{const c=readControl(filename,controls,{maximum:2*1024**2,json:false});if(owners.some(owner=>!sourcePredatesOccurrence(c.control,owner)))unknown(unknownReaders,'source-loaded-provenance','Reader source changed after this native occurrence started; current bytes cannot establish loaded code',c.control);if(!compatibleSourceReader(root,expected,c.control,controls,platform,owners))unknown(unknownReaders,'selected-unadopted-reader-source','Selected source imports unreviewed reader code',c.control);}
  catch(error){unknown(unknownReaders,'selected-unadopted-reader-source',String(error.message).slice(0,200),{path:filename,sha256:'0'.repeat(64)});}
 }
}

// The reviewed parent loads its literal module closure. Payload readers are
// fresh children whose current first-byte contracts stay independently checked.
function packageCdFiniteDelegation(row,home,allocation,component,controls,references,adoption,owners=[]){
 if(!(expandedAppComponent(allocation,component)||packageArchiveComponent(allocation,component))||!['package-cd-finite-delegation','package-cd-finite-relay'].includes(row.invocationRole?.kind)||row.pid===undefined)return false;
 try{
  const root=sourceRoot(row.source),role=row.invocationRole,owner=owners.find(v=>v.pid===row.pid);strictKeys(role,['kind','configPath','targetId','packageWorker','reservationId'],role.kind==='package-cd-finite-relay'?['wrapperPath','stopFile','nodePath']:[]);need(owner&&owner.ppid===row.ppid,'Original finite PackageCD owner required');nativeInvocationUnchanged(row,owner);
  need(row.basename==='package-cd.cjs'&&role.configPath===path.join(home,'.aglit-ai/package-cd/config.json')&&/^[a-z0-9][a-z0-9-]{0,63}$/.test(role.targetId),'Original finite PackageCD invocation required');
  const entry=readControl(row.source,controls,{json:false,maximum:2*1024**2}),profile=readerPolicy.packageCdFinite?.find(p=>p.files['packages/pipeline-app/scripts/package-cd.cjs']===entry.control.sha256);need(profile&&equal(profile.dynamicImportEdges,[]),'Unreviewed PackageCD loaded module closure');need(expandedAppComponent(allocation,component)||certifiedArchiveInputRole(profile,allocation,component),'PackageCD archive input envelope is not certified');
  const relay=role.kind==='package-cd-finite-relay';need(row.nativeScriptTokenIndex===(relay?8:1),'Actual PackageCD invocation token differs');
  if(relay){need(role.wrapperPath===path.join(root,'scripts/deploy/with-heavy-deploy-lease.js')&&object(row.readerEnvironmentPresence)&&equal(Object.keys(row.readerEnvironmentPresence),['AGLIT_PACKAGE_OUTPUT_OPERATION'])&&row.readerEnvironmentPresence.AGLIT_PACKAGE_OUTPUT_OPERATION===false,'Relay conditional package-output reader remains unknown');for(const [relative,digest]of Object.entries(profile.relayFiles)){const c=sourceDigest(path.join(root,relative),digest,controls);need(sourcePredatesOccurrence(c.control,owner),'Relay loaded source changed after native start');}for(const p of [role.stopFile,role.nodePath])exactPath(p);}
  for(const [relative,digest]of Object.entries(profile.files)){const c=sourceDigest(path.join(root,relative),digest,controls);if(!relay)need(sourcePredatesOccurrence(c.control,owner),'PackageCD loaded module changed after native start');}
  const config=readControl(role.configPath,controls),p=projectKnownAuthority('package-cd-config',config.value,{...config.control,cdCapturedProjected:true});need(p.complete,'Original finite PackageCD config required');need(relay||sourcePredatesOccurrence(config.control,owner),'PackageCD loaded configuration changed after native start');
  const targets=config.value.targets.filter(t=>(!t.platform||t.platform==='darwin')&&t.id===role.targetId);need(targets.length===1&&['packages/desktop-app','packages/host-app'].includes(targets[0].package),'Exact finite Mac package target required');if(packageArchiveComponent(allocation,component))need(normalMacArchiveTarget(targets[0]),'Custom PackageCD scripts/stages require their own archive input contract');if(role.packageWorker!==null)need(role.packageWorker===path.posix.basename(targets[0].package)&&role.reservationId===null,'Finite PackageCD worker target differs');else need(role.reservationId===null||UUID.test(role.reservationId),'Original finite reservation differs');
  const scopes=[root,role.configPath,exactPath(config.value.stateDirectory),...targets.map(t=>exactPath(t.directory))];if(relay)scopes.push(role.stopFile,role.nodePath);admitFiniteScopeRoutes(scopes,controls);const disjoint=fixedScope(scopes,component,{...config.control,authorityKind:'verified-finite-package-cd-parent'},references);
  const future=[];inspectSourceReaders(root,adoption,controls,future,[],allocation.platform);need(!future.length,'Future PackageCD consumer source contract is unreviewed');nativeInvocationUnchanged(row,owner);
  controls.push({path:row.source,verifiedFiniteReaderRole:role.kind,sourceClosureSha256:hash(JSON.stringify(profile)),actualOccurrence:owner,configurationSha256:config.control.sha256,targetId:role.targetId,packageWorker:role.packageWorker,reservationId:role.reservationId,loadedParentOnly:!relay,packageCdLoadedByRelay:false,futureConsumerLoadedByParent:false,...finiteComponentClaims(allocation,component),candidateInputScopeDisjoint:disjoint});return disjoint;
 }catch(error){controls.push({path:row.source,finiteReaderRoleUnqualified:true,role:row.invocationRole.kind,reason:String(error.message).slice(0,180)});return false;}
}

function nativeInputReaderCoverage(root,consumer,inventory,controls,owners=[]){
 try{
  exactPath(root);const expected=inventory.find(row=>row.consumer===consumer);need(expected?.adopted===true&&SHA.test(expected.sourceSha256||''),'Current native-input consumer is not adopted');
  const ownRoot=path.resolve(__dirname,'../..'),relative=path.relative(ownRoot,expected.file);need(!relative.startsWith('..')&&!path.isAbsolute(relative),'Closed native-input consumer source required');
  const consumerSource=readControl(path.join(root,relative),controls,{json:false,maximum:2*1024**2}),ownHelper=readControl(path.join(__dirname,'package-output-use.cjs'),controls,{json:false,maximum:2*1024**2}),helper=readControl(path.join(root,'scripts/deploy/package-output-use.cjs'),controls,{json:false,maximum:2*1024**2});
  need(consumerSource.control.sha256===expected.sourceSha256&&sameInputAdmissionHelper(helper.control.sha256,ownHelper.control.sha256)||reviewedHostNativeInputCompatible(expected,consumerSource.control.sha256,helper.control.sha256,ownHelper.control.sha256),'Native-input reader differs from the reviewed first-byte contract');
  for(const owner of owners){need(sourcePredatesOccurrence(consumerSource.control,owner)&&sourcePredatesOccurrence(helper.control,owner),'Native-input source changed after current occurrence began');need(lifecycle.sameOccurrence(owner,lifecycle.occurrence(owner.pid)),'Native-input reader occurrence changed');}
  controls.push({path:consumerSource.control.path,qualifiedNativeInputReader:consumer,helperSha256:helper.control.sha256,currentOccurrences:owners,configuredFutureReaderSourceOnly:owners.length===0});return true;
 }catch(error){controls.push({path:root,nativeInputReaderCoverage:false,consumer,reasonCode:'source-or-native-occurrence-unqualified'});return false;}
}
function validateInputSchema(value,rule,root=rule){
 if(rule.$ref){need(rule.$ref.startsWith('#/'),'Unknown native input schema reference');rule=rule.$ref.slice(2).split('/').reduce((v,k)=>v?.[k],root);need(rule,'Missing native input schema definition');}
 const type=value===null?'null':Array.isArray(value)?'array':Number.isSafeInteger(value)?'integer':typeof value;
 if(rule.type)need((Array.isArray(rule.type)?rule.type:[rule.type]).some(t=>t===type||t==='object'&&object(value)||t==='number'&&type==='integer'),'Native input schema type differs');
 if(Object.hasOwn(rule,'const'))need(equal(value,rule.const),'Native input schema constant differs');if(rule.enum)need(rule.enum.some(v=>equal(v,value)),'Native input schema enum differs');
 if(typeof value==='string'){if(rule.pattern)need(new RegExp(rule.pattern).test(value),'Native input schema string differs');need(value.length>=(rule.minLength??0)&&value.length<=(rule.maxLength??Infinity),'Native input schema string bound');}
 if(typeof value==='number')need(Number.isFinite(value)&&value>=(rule.minimum??-Infinity)&&value<=(rule.maximum??Infinity),'Native input schema number bound');
 if(object(value)){need((rule.required||[]).every(k=>Object.hasOwn(value,k))&&(!rule.additionalProperties?Object.keys(value).every(k=>Object.hasOwn(rule.properties||{},k)):true),'Unknown native input schema field');for(const [k,v]of Object.entries(value))if(rule.properties?.[k])validateInputSchema(v,rule.properties[k],root);}
 if(Array.isArray(value)){need(value.length>=(rule.minItems??0)&&value.length<=(rule.maxItems??Infinity),'Native input array bound');if(rule.items)for(const v of value)validateInputSchema(v,rule.items,root);}
 return value;
}
function inputSourceContract(relative,controls,contracts,{json=false,readerSourceRoot}={}){
 const ownRoot=path.resolve(__dirname,'../..');let c;
 try{c=readControl(path.join(ownRoot,relative),controls,{json,maximum:1048576});}
 catch(error){
  // Sparse controllers omit Host scripts. Borrow only the exact three reviewed
  // parser contracts from the selected, separately admitted Host reader source.
  if(error.code!=='ENOENT'||!readerSourceRoot||!Object.hasOwn(HOST_INPUT_CONTRACT_FALLBACK,relative))throw error;
  c=readControl(path.join(exactPath(readerSourceRoot),relative),controls,{json,maximum:1048576});
  need(c.control.sha256===HOST_INPUT_CONTRACT_FALLBACK[relative],'Unknown selected Host parser contract');
 }
 const prior=contracts.get(relative);need(!prior||prior.sourceSha256===c.control.sha256,'Native input source contract changed during inspection');const roots=new Set(prior?.readerSourceRoots||[]);if(readerSourceRoot)roots.add(exactPath(readerSourceRoot));contracts.set(relative,{consumer:'host-native-input-contract',file:c.control.path,relative,sourceSha256:c.control.sha256,adopted:true,readerSourceRoots:[...roots].sort()});return c;
}
function selectedHostParser(readerSourceRoot,controls,contracts){
 const source=inputSourceContract('packages/host-app/scripts/cd-native-inputs.cjs',controls,contracts,{json:false,readerSourceRoot});
 if(source.control.path===path.resolve(__dirname,'../../packages/host-app/scripts/cd-native-inputs.cjs'))return null;
 const schema=inputSourceContract('packages/host-app/scripts/cd-native-inputs.schema.json',controls,contracts,{json:true,readerSourceRoot});
 const vendor=inputSourceContract('packages/host-app/scripts/cd-native-inputs-v2.schema.json',controls,contracts,{json:true,readerSourceRoot});
 need(source.control.sha256===HOST_INPUT_CONTRACT_FALLBACK['packages/host-app/scripts/cd-native-inputs.cjs']&&schema.control.sha256===HOST_INPUT_CONTRACT_FALLBACK['packages/host-app/scripts/cd-native-inputs.schema.json']&&vendor.control.sha256===HOST_INPUT_CONTRACT_FALLBACK['packages/host-app/scripts/cd-native-inputs-v2.schema.json'],'Exact selected Host pure parser required');
 const start=source.source.indexOf('function closed(value,names){'),end=source.source.indexOf('\nasync function admit(',start);
 need(start>=0&&end>start,'Reviewed pure Host parser slice required');
 // Execute only the held, hash-reviewed closed()/parse() functions. No module
 // loading, filesystem, child, admission or dependency provisioning code runs.
 return new Function('path','schema','vendorSchema','fail','\"use strict\";\n'+source.source.slice(start,end)+'\nreturn parse;')(path,schema.value,vendor.value,()=>{throw Error('Selected Host native input differs from reviewed contract');});
}
function pinnedInputIdentity(filename,maximum,controls){
 exactPath(filename);files.canonical(filename);const before=fs.lstatSync(filename,{bigint:true});need(before.isFile()&&before.nlink===1n&&[0n,BigInt(process.getuid())].includes(before.uid)&&!(before.mode&0o022n)&&before.size>0n&&before.size<=BigInt(maximum),'Unknown pinned native archive identity');const fd=fs.openSync(filename,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
 try{need(equal(stamp(before),stamp(fs.fstatSync(fd,{bigint:true})))&&equal(stamp(before),stamp(fs.lstatSync(filename,{bigint:true}))),'Pinned native archive changed opening');const c={path:filename,native:stamp(before),resourceBytesNotHydrated:true};controls.push(c);return c;}finally{fs.closeSync(fd);}
}
// A selected input path remains a reference after an explicit artifact-pool
// reset. Only these two fixed readers have no nested local-path expansion.
// An absent whole legacy payload directory is evidence of unavailable bytes,
// never evidence that its selected reference has been released.
function selectedAbsentGuestInput(q,context,controls,references,contracts){
 if(!context||!['AGLIT_CUSTOMER_MAC_GUEST_ARCHIVE','AGLIT_CUSTOMER_GUEST_BASELINE_MANIFEST'].includes(q.inputName))return false;
 const payload=path.dirname(q.path),leaf=path.basename(q.path);exactPath(context.artifactRoot);exactPath(context.component.path);
 if(path.dirname(payload)!==context.artifactRoot||!/^customer-native-guest-archive-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(path.basename(payload))||!(q.inputName==='AGLIT_CUSTOMER_MAC_GUEST_ARCHIVE'?/^Aglit\.Guest-\d+\.\d+\.\d+-mac-arm64\.zip$/.test(leaf):leaf==='customer-guest-baseline.json'))return false;
 try{fs.lstatSync(payload);return false;}catch(error){if(error.code!=='ENOENT')throw error;}
 const resolved=resolveReference(payload,controls,Date.now()+3000);need(resolved===payload&&!overlaps(resolved,context.component.path),'Missing selected guest input could alias the candidate');
 if(q.inputName==='AGLIT_CUSTOMER_GUEST_BASELINE_MANIFEST'){const schema=inputSourceContract('scripts/deploy/customer-guest-archive.schema.json',controls,contracts,{json:true,readerSourceRoot:q.readerSourceRoot});need(schema.control.sha256==='fef87c62171a8fa801e75765daa1445a0c809f49535750f02284c7b00341520b','Missing selected guest descriptor schema is unreviewed');}
 try{fs.lstatSync(payload);throw Error('Selected guest input payload reappeared');}catch(error){if(error.code!=='ENOENT')throw error;}
 controls.push({path:payload,selectedInputPayloadAbsent:true,selectedInputPath:q.path,inputName:q.inputName,declaredSha256:q.expectedSha256,readerContract:'fixed-guest-input-no-nested-local-paths',resetAuthorityClaim:false,selectedReferenceReleased:false});
 ref(references,{authorityKind:'selected-pinned-native-input',path:q.path,sha256:q.expectedSha256},'selected-unavailable-native-input',q.path,{inputName:q.inputName,declaredSha256:q.expectedSha256,payloadAbsent:true});
 return true;
}
function expandPinnedNativeInput(q,controls,references,contracts,context){
 const ownRoot=path.resolve(__dirname,'../..'),readerRoot=q.readerSourceRoot===undefined?ownRoot:exactPath(q.readerSourceRoot);need(typeof q.inputName==='string'&&SHA.test(q.expectedSha256||''),'Original native input pin required');
 inputSourceContract('scripts/deploy/pipeline-host-producer.cjs',controls,contracts,{readerSourceRoot:readerRoot});const isArchive=q.inputName.endsWith('_ARCHIVE');
 if(selectedAbsentGuestInput(q,context,controls,references,contracts))return;
 if(isArchive){const c=pinnedInputIdentity(q.path,32*1024**3,controls);c.declaredSha256=q.expectedSha256;ref(references,{authorityKind:'selected-pinned-native-input',path:q.path,sha256:q.expectedSha256},'selected-native-archive-base',q.path,{declaredSha256:q.expectedSha256,fullArchiveBytesHydrated:false});return;}
 const c=readControl(q.path,controls,{maximum:3*1024**2,json:false});need(c.control.sha256===q.expectedSha256,'Pinned native input bytes changed');const base={...c.control,authorityKind:'selected-pinned-native-input'};ref(references,base,'selected-native-base-descriptor',q.path,{inputName:q.inputName});const json=()=>{const v=JSON.parse(c.source);need(object(v),'Native input descriptor object required');return v;};
 const schema=(relative,value,key)=>{const r=inputSourceContract(relative,controls,contracts,{json:true,readerSourceRoot:readerRoot}).value;return validateInputSchema(value,key?r.$defs[key]:r,r);};
 const sibling=(leaf,expected,bytes)=>{need(typeof leaf==='string'&&path.basename(leaf)===leaf&&SHA.test(expected||'')&&Number.isSafeInteger(bytes)&&bytes>0&&bytes<=1048576,'Closed native sibling pin required');const file=path.join(path.dirname(q.path),leaf),r=readControl(file,controls,{json:false,maximum:1048576});need(r.control.sha256===expected&&Number(fs.lstatSync(file,{bigint:true}).size)===bytes,'Pinned native sibling bytes changed');ref(references,base,'selected-native-sibling-resource',file,{declaredSha256:expected});return r;};
 if(q.inputName==='AGLIT_CUSTOMER_GUEST_BASELINE_MANIFEST')schema('scripts/deploy/customer-guest-archive.schema.json',json());
 else if(q.inputName==='AGLIT_CUSTOMER_MAC_FACTORY_BUNDLE_MANIFEST'){
  const v=schema('scripts/deploy/customer-mac-factory-bundle.schema.json',json());for(const [leaf,digest,bytes]of [['customer-mac-factory.json','catalogSha256','catalogBytes'],['customer-tart-channel','transportHelperSha256','transportHelperBytes'],['customer-mac-vnc-client','vncHelperSha256','vncHelperBytes'],['customer-guest-desktop-observer','observerSha256','observerBytes'],['customer-tart-lifetime','lifetimeHelperSha256','lifetimeHelperBytes']])sibling(leaf,v[digest],v[bytes]);
 }else if(q.inputName==='AGLIT_CUSTOMER_RESTORE_HELPER_MANIFEST'){const v=schema('scripts/deploy/customer-controller-restore.schema.json',json());sibling('customer-restore-image',v.sha256,v.bytes);}
 else if(q.inputName==='AGLIT_CUSTOMER_VENDOR_BOOTSTRAP_MANIFEST'){
  inputSourceContract('scripts/deploy/customer-mac-vendor-bootstrap.cjs',controls,contracts,{readerSourceRoot:readerRoot});const v=schema('scripts/vm/mac/customer-vendor-bootstrap.schema.json',json(),'nativeManifest'),bundle=path.dirname(path.dirname(path.dirname(q.path))),contents=path.join(bundle,'Contents'),resources=path.join(contents,'Resources'),signature=path.join(contents,'_CodeSignature');need(path.basename(bundle)==='AglitVendorBootstrap.bundle'&&q.path===path.join(resources,'customer-vendor-bootstrap.json'),'Unknown vendor native bundle prefix');ref(references,base,'selected-vendor-native-bundle',bundle);
  const closedEntries=(directory,expected)=>{files.directory(directory);const names=fs.readdirSync(directory).sort();need(equal(names,expected.slice().sort()),'Native vendor bundle membership changed');controls.push({path:directory,selectedNativeResourceEntries:names});};const helper=sibling('customer-vendor-bootstrap',v.sha256,v.bytes),compilation=sibling('compilation-receipt.json',v.compilerReceiptSha256,Number(fs.lstatSync(path.join(resources,'compilation-receipt.json'),{bigint:true}).size));const cv=schema('scripts/vm/mac/customer-vendor-bootstrap.schema.json',JSON.parse(compilation.source),'compilation');need(cv.sourceCommit===v.sourceCommit&&cv.codePrefixSha256===v.codePrefixSha256&&Object.entries(v.sourceHashes).every(([relative,digest])=>cv.sourceHashes[relative]===digest)&&cv.target===v.target,'Native vendor compilation binding differs');
  const sig=['CodeResources','CodeDirectory','CodeRequirements','CodeSignature'];closedEntries(bundle,['Contents']);closedEntries(contents,['Info.plist','Resources','_CodeSignature']);closedEntries(resources,['customer-vendor-bootstrap','customer-vendor-bootstrap.json','compilation-receipt.json']);closedEntries(signature,sig);
  for(const file of [path.join(contents,'Info.plist'),...sig.map(n=>path.join(signature,n))]){readControl(file,controls,{json:false,maximum:1048576});ref(references,base,'selected-vendor-signature-resource',file);}
  for(const [relative,expected]of Object.entries(v.sourceHashes)){const file=path.join(readerRoot,relative),r=readControl(file,controls,{json:false,maximum:1048576});need(r.control.sha256===expected,'Selected vendor source pin changed');ref(references,base,'selected-vendor-source-resource',file,{declaredSha256:expected});}
 }else if(q.inputName!=='AGLIT_CUSTOMER_FLEET_PUBLIC_KEYS')throw Error('Unknown pinned Host native input family');
}
// Preserve every state selector. Only the actual writer's clock and validated
// command-report observer are non-input data; atomic status replacements remain
// fully held/read/audited, with path, presence, owner, mode and device in policy.
function targetStateInputAuthority(value,control,provenance){
 need(object(value)&&typeof provenance.expectedPackage==='string'&&/^packages\/[a-z0-9-]+(?:\/[a-z0-9-]+)?$/.test(provenance.expectedPackage)&&typeof provenance.target==='string'&&/^[a-z0-9][a-z0-9-]{0,63}$/.test(provenance.target),'Original target state owner required');
 if(value.id!==undefined)need(value.id===provenance.target,'Target state ID owner differs');
 if(value.package!==undefined)need(value.package===provenance.expectedPackage,'Target state package owner differs');
 const semantic=JSON.parse(JSON.stringify(value));
 if(Object.hasOwn(value,'gateObservations')){
  need(Array.isArray(value.gateObservations)&&value.gateObservations.length<=17,'Closed gate observation inventory required');const stages=new Set();
  semantic.gateObservations=value.gateObservations.map(row=>{strictKeys(row,['stage','observedAt'],['revision','enabled']);need(typeof row.stage==='string'&&/^[a-z0-9][a-z0-9-]{0,63}$/.test(row.stage)&&!stages.has(row.stage)&&typeof row.observedAt==='string'&&row.observedAt.length<=64&&Number.isFinite(Date.parse(row.observedAt))&&Object.hasOwn(row,'revision')===Object.hasOwn(row,'enabled'),'Closed gate status observation required');stages.add(row.stage);if(Object.hasOwn(row,'revision'))need(Number.isSafeInteger(row.revision)&&row.revision>=0&&typeof row.enabled==='boolean','Closed gate revision/status required');const {observedAt,...input}=row;return input;});
 }
 if(Object.hasOwn(value,'execution')){require('../../packages/pipeline-app/src/package-cd-report.cjs').parsePipelineExecution(value.execution);semantic.execution={validatedCommandReportPresent:true};}
 control.packageCdStateInputAuthority={kind:'aglit-package-cd-state-input-authority-v1',version:1,target:provenance.target,expectedPackage:provenance.expectedPackage,sha256:hash(canonicalValue(semantic))};
}
// Capacity ownership exposes status only; actual captured source/state/inputs
// remain separate controls. Preserve these audit rows without treating activity
// as an input selector.
function observationKeys(value,expected){return object(value)&&equal(Object.keys(value).sort(),expected.slice().sort());}
function inputFingerprintControls(controls){
 const filtered=controls.filter(control=>{
  if(!Object.hasOwn(control,'selectedOwnerState'))return true;
  need(observationKeys(control,['path','selectedOwnerState'])&&exactPath(control.path)===control.path&&path.basename(control.path)==='journal.sqlite'&&path.basename(path.dirname(control.path))==='package-dispatch'&&Array.isArray(control.selectedOwnerState)&&control.selectedOwnerState.length<=6,'Closed capacity audit observation required');
  const owners=new Set();for(const row of control.selectedOwnerState){need(Array.isArray(row)&&row.length===2&&typeof row[0]==='string'&&!owners.has(row[0])&&observationKeys(row[1],['status'])&&['starting','running','held','interrupted'].includes(row[1].status),'Closed capacity owner status required');require('../../packages/pipeline-app/scripts/package-cd-dispatcher.cjs').validatePackageOwner(row[0]);owners.add(row[0]);}
  return false;
 });
 const projected=filtered.map(control=>{if(!Object.hasOwn(control,'packageCdStateInputAuthority'))return control;need(observationKeys(control,['path','sha256','native','packageCdStateInputAuthority'])&&SHA.test(control.sha256)&&Array.isArray(control.native)&&control.native.length===10&&control.native.every(value=>typeof value==='string'&&/^[0-9]+$/.test(value)),'Closed target state native audit required');const authority=control.packageCdStateInputAuthority;strictKeys(authority,['kind','version','target','expectedPackage','sha256']);need(authority.kind==='aglit-package-cd-state-input-authority-v1'&&authority.version===1&&SHA.test(authority.sha256),'Closed target state semantic authority required');return {path:control.path,packageCdStateInputAuthority:authority,nativeOwnerAndDevice:[0,2,3,4,5].map(index=>control.native[index])};});
 const seen=new Set();return projected.filter(control=>{const key=JSON.stringify(control);if(seen.has(key))return false;seen.add(key);return true;});
}
function disappearedNativeObservations(previous,fresh){
 need(previous.complete&&fresh.complete&&previous.matches.length===0&&fresh.matches.length===0&&equal(previous.component,fresh.component)&&equal(previous.references,fresh.references)&&equal(previous.unknownReaders,fresh.unknownReaders),'Package references incomplete or changed; preserve original component');
 const before=inputFingerprintControls(previous.controls),after=inputFingerprintControls(fresh.controls),counts=new Map();for(const row of after){const key=JSON.stringify(row);counts.set(key,(counts.get(key)||0)+1);}
 const removed=[];for(const row of before){const key=JSON.stringify(row),count=counts.get(key)||0;if(count)counts.set(key,count-1);else removed.push(row);}
 need(removed.length>0&&removed.length<=4096&&[...counts.values()].every(count=>count===0),'Package references incomplete or changed; preserve original component');
 for(const row of removed){const owner=row.selectedNativeOccurrence;need(observationKeys(row,['path','selectedNativeOccurrence'])&&exactPath(row.path)===row.path&&observationKeys(owner,['pid','ppid','pgid','uid','startSeconds','startMicroseconds'])&&['pid','ppid','pgid','uid'].every(key=>Number.isSafeInteger(owner[key]))&&owner.pid>0&&owner.ppid>=0&&owner.pgid>0&&owner.uid===process.getuid()&&typeof owner.startSeconds==='string'&&typeof owner.startMicroseconds==='string'&&/^[1-9]\d{0,19}$/.test(owner.startSeconds)&&/^\d{1,6}$/.test(owner.startMicroseconds)&&Number(owner.startMicroseconds)<1000000,'Package references incomplete or changed; preserve original component');}
 // A reused PID, exec change, or actor still present cannot qualify. This is
 // only fresh complete absence of already-qualified observations, not closure
 // of their descendants. All source/config/alias controls and refs stayed exact.
 const inventory=lifecycle.nativeSnapshot();need(removed.every(row=>!inventory.rows.some(owner=>owner.pid===row.selectedNativeOccurrence.pid)),'Package references incomplete or changed; preserve original component');
 return {kind:'aglit-package-reference-native-observation-loss-v1',version:1,removedCount:removed.length,removedSha256:hash(JSON.stringify(removed)),samples:removed.slice(0,8).map(row=>({path:row.path,occurrence:row.selectedNativeOccurrence})),completeNativeInventorySha256:inventory.sha256,descendantClosureInferred:false};
}
function snapshot({allocation:a,component,operationRoot}){
 need(object(a)&&object(component)&&SHA.test(component.id||''),'Original sealed component identity required');exactPath(component.path);exactPath(operationRoot);
 need(a.kind==='aglit-normal-package-output-allocation-v1'&&a.version===1&&UUID.test(a.id)&&a.platform==='mac'&&['desktop-app','host-app'].includes(a.packageName)&&a.capsule===path.join(operationRoot,a.id)&&path.basename(operationRoot)==='.package-operations-'+a.packageName&&overlaps(a.payloadRoot,component.path)&&component.path!==a.payloadRoot&&component.path.startsWith(a.payloadRoot+path.sep),'Only exact new-format Mac component allowed');
 return referenceSnapshot({allocation:JSON.parse(JSON.stringify(a)),component:{id:component.id,path:component.path},operationRoot});
}

function snapshotControllerSource({configurationPath,generationId,invocationId}){
 exactPath(configurationPath);need(process.platform==='darwin'&&UUID.test(generationId||'')&&UUID.test(invocationId||''),'Original new-only Mac controller request required');
 const home=fs.realpathSync(require('node:os').userInfo().homedir);need(configurationPath===path.join(home,'.aglit-ai/package-cd/config.json'),'Canonical original PackageCD selector required');
 const admissionControls=[],config=readControl(configurationPath,admissionControls);need(projectKnownAuthority('package-cd-config',config.value,{...config.control,cdCapturedProjected:true}).complete,'Unknown source controller configuration');
 need(config.value.stateDirectory===path.join(home,'.aglit-ai/package-cd/state'),'Exact canonical controller pool required');
 const pool=path.join(config.value.stateDirectory,'controllers'),source=path.join(pool,'generations',generationId,'source'),capsule=path.join(path.dirname(source),'source-retention/invocations',invocationId);
 files.directory(source);files.directory(capsule,true);
 const admission=readControl(path.join(capsule,'admission.json'),admissionControls,{canonicalJson:true,maximum:4*1024**2}),closing=readControl(path.join(capsule,'closing.json'),admissionControls,{canonicalJson:true});const a=admission.value,z=closing.value;
 strictKeys(a,['kind','version','id','generationId','sourceRoot','sourceCommit','repository','common','registration','configPath','configSha256','hostname','uid','device','launcherContract','sourceRole','state','controls','child','launcher','childArgvSha256','observedAt','nativeClosureVerified']);
 strictKeys(z,['kind','version','id','generationId','admissionSha256','state','child','returned','exitCode','packageOwnersEmpty','nativeClosureVerified','observedAt']);
 need(a.kind==='aglit-controller-source-invocation-v1'&&a.version===1&&a.id===invocationId&&a.generationId===generationId&&a.sourceRoot===source&&a.sourceRole==='controller-generation'&&a.state==='admitted'&&a.configPath===configurationPath&&SOURCE.test(a.sourceCommit)&&SHA.test(a.configSha256)&&a.uid===process.getuid()&&a.nativeClosureVerified===false,'Unknown original source admission');
 need(z.kind==='aglit-controller-source-closing-v1'&&z.version===1&&z.id===a.id&&z.generationId===a.generationId&&z.admissionSha256===admission.control.sha256&&z.state==='closing'&&z.returned===true&&z.packageOwnersEmpty===true&&z.nativeClosureVerified===false&&equal(z.child,a.child)&&Number.isInteger(z.exitCode)&&z.exitCode>=0&&z.exitCode<=255,'Unknown explicit returned source closing');
 strictKeys(a.device,['uid','hostname','hardwareUuid']);need(a.device.uid===process.getuid()&&a.device.hostname===a.hostname&&/^[A-Fa-f0-9-]{36}$/.test(a.device.hardwareUuid),'Original source device binding required');
 need(a.hostname===require('node:os').hostname(),'Original source hostname binding changed');
 strictKeys(a.launcherContract,['root','argv','argvSha256','profileSha256','files','absent']);exactPath(a.launcherContract.root);need(Array.isArray(a.launcherContract.argv)&&a.launcherContract.argv.length===4&&a.launcherContract.argv[1]===path.join(a.launcherContract.root,'packages/pipeline-app/scripts/package-cd.cjs')&&a.launcherContract.argv[2]==='--config'&&a.launcherContract.argv[3]===configurationPath&&SHA.test(a.launcherContract.argvSha256||'')&&sourceArgumentDigest(a.launcherContract.argv)===a.launcherContract.argvSha256,'Unknown original launcher argument contract');exactPath(a.launcherContract.argv[0]);
 for(const owner of [a.child,a.launcher]){strictKeys(owner,['pid','ppid','pgid','uid','startSeconds','startMicroseconds']);need(['pid','ppid','pgid','uid'].every(k=>Number.isSafeInteger(owner[k]))&&owner.pid>1&&owner.ppid>=0&&owner.pgid>0&&owner.uid===a.uid&&/^[1-9]\d{0,19}$/.test(owner.startSeconds)&&/^\d{1,6}$/.test(owner.startMicroseconds)&&Number(owner.startMicroseconds)<1000000,'Unknown original source native occurrence');}need(a.child.ppid===a.launcher.pid&&SHA.test(a.childArgvSha256||'')&&sourceArgumentDigest([a.launcherContract.argv[0],path.join(source,'packages/pipeline-app/scripts/package-cd.cjs'),'--config',configurationPath,'--controller-generation',generationId])===a.childArgvSha256,'Original child argument contract differs');
 for(const p of [a.repository,a.common,a.registration])exactPath(p);need(a.common===path.join(a.repository,'.git')&&path.dirname(a.registration)===path.join(a.common,'worktrees'),'Unknown original source registration route');
 const hw=spawnSync('/usr/sbin/ioreg',['-rd1','-c','IOPlatformExpertDevice'],{encoding:'utf8',timeout:5000,maxBuffer:1048576,stdio:['ignore','pipe','pipe']});need(!hw.error&&!hw.signal&&hw.status===0&&!hw.stderr&&new RegExp('"IOPlatformUUID"\\s*=\\s*"'+a.device.hardwareUuid+'"','i').test(hw.stdout),'Original source native hardware changed');
 const profile=readerPolicy.bootstrap.find(p=>hash(Buffer.from(JSON.stringify(p)+'\n'))===a.launcherContract?.profileSha256);need(profile&&equal(profile.files,a.launcherContract.files)&&equal(profile.absent||[],a.launcherContract.absent),'Unreviewed immutable parent contract');
 strictKeys(a.controls,['active','prepare','ready','config','gitLink','gitLocked','gitHead','gitIndex','gitBackLink','gitCommon','contract','controller','entry','nativeObserver','sourceDirectory','registrationDirectory','generationDirectory',...Object.keys(profile.files).map(k=>'launcher:'+k)]);for(const row of Object.values(a.controls)){strictKeys(row,['volume','identity','birth','metadata','sha256','path']);exactPath(row.path);need(Array.isArray(row.identity)&&[5,9].includes(row.identity.length)&&row.identity.every(v=>typeof v==='string'&&/^\d+$/.test(v))&&Array.isArray(row.birth)&&row.birth.length===2&&row.birth.every(Number.isSafeInteger)&&(row.sha256===null||SHA.test(row.sha256||'')),'Unknown original native source control');}
 const sourceHome=path.dirname(source),originalPaths={active:path.join(pool,'active.json'),prepare:path.join(sourceHome,'prepare.json'),ready:path.join(sourceHome,'ready.json'),config:configurationPath,gitLink:path.join(source,'.git'),gitLocked:path.join(a.registration,'locked'),gitHead:path.join(a.registration,'HEAD'),gitIndex:path.join(a.registration,'index'),gitBackLink:path.join(a.registration,'gitdir'),gitCommon:path.join(a.registration,'commondir'),contract:path.join(source,'scripts/deploy/package-cd-controller-source-retention.cjs'),controller:path.join(source,'packages/pipeline-app/scripts/package-cd-controller.cjs'),entry:path.join(source,'packages/pipeline-app/scripts/package-cd.cjs'),nativeObserver:path.join(source,'scripts/deploy/package-output-native-custody.py'),sourceDirectory:source,registrationDirectory:a.registration,generationDirectory:sourceHome,...Object.fromEntries(Object.keys(profile.files).map(relative=>['launcher:'+relative,path.join(a.launcherContract.root,relative)]))};for(const [key,p]of Object.entries(originalPaths))need(a.controls[key].path===p,'Original native source control route changed');need(a.controls.config.sha256===a.configSha256,'Original source configuration provenance differs');
 const pipelinePath=path.join(home,'.aglit-ai/pipeline/config.json'),pipeline=readControl(pipelinePath,admissionControls),artifactRoot=require('./pipeline-build-workspace.cjs').artifactRoot(pipeline.value);exactPath(artifactRoot);
 const context={home,device:a.device,artifactRoot,platform:'mac'},component={kind:'controller-generation-source',id:hash(JSON.stringify({generationId,invocationId,source,admissionSha256:admission.control.sha256})),generationId,invocationId,path:source,admissionSha256:admission.control.sha256,closingSha256:closing.control.sha256};
 const request={controllerSource:context,component,operationRoot:null,sourceRequest:{configurationPath,generationId,invocationId}};
 controllerSourceContexts.set(context,{component,admissionControls,configurationPath,pipelinePath,configurationSha256:config.control.sha256,admissionSha256:admission.control.sha256,closingSha256:closing.control.sha256,originalLauncher:a.launcher,originalLauncherArgv:a.launcherContract.argv,originalGenerationId:a.generationId});
 return referenceSnapshot(request);
}
// A distinct dependency-only authority. It cannot admit a normal output,
// controller generation, arbitrary source root, or unclosed historical intent.
// Dependency admission is separate from expanded App/archive certificates.
function captureDependencyComponent(context,component){const admitted=captureDependencyContexts.get(context);return Boolean(admitted&&admitted.component.kind==='package-cd-capture-generated-dependencies'&&admitted.component.id===component.id&&admitted.component.path===component.path);}
function captureReaderEnvironment(owner,controls,{publisher=false,executableOnly=false}={}){
 const script=String.raw`import json,sys,runpy,ctypes,struct,re
v=json.load(sys.stdin);n=runpy.run_path(sys.argv[1],run_name='capture_environment_observer');before=n['occurrence'](v['pid']);assert before==v
lib=ctypes.CDLL(None,use_errno=True);mib=(ctypes.c_int*3)(1,49,v['pid']);size=ctypes.c_size_t();assert lib.sysctl(mib,3,None,ctypes.byref(size),None,0)==0 and 4<size.value<=2*1024**2
buf=ctypes.create_string_buffer(size.value);assert lib.sysctl(mib,3,buf,ctypes.byref(size),None,0)==0
raw=buf.raw[:size.value];argc=struct.unpack_from('=i',raw)[0];assert 0<argc<=4096
at=raw.find(b'\0',4);assert at>=4
while at<len(raw)and raw[at]==0:at+=1
for _ in range(argc):
 end=raw.find(b'\0',at);assert end>=at;at=end+1
keys=[b'AGLIT_RELEASE_DIR',b'AGLIT_DEPLOY_WORK_DIR',b'AGLIT_PIPELINE_RUNNER_CONFIG',b'AGLIT_REMOTE_ACCESS_SOURCE_DIST_DIR',b'AGLIT_REMOTE_ACCESS_DIST_DIR',b'AGLIT_PIPELINE_NATIVE_RECOVERY_SOURCE'];keys+=([b'AGLIT_NATIVE_ELICITATION_TYPESCRIPT',b'TMPDIR',b'TEMP',b'TMP']if sys.argv[2]=='publisher'else[]);paths={k.decode():None for k in keys};seen=set();operation=False;unsafe={k:False for k in ['NODE_PATH','PYTHONPATH','PYTHONHOME','AGLIT_RELEASE_PYTHON','AGLIT_DESKTOP_DIST_SOURCE','AGLIT_ELECTRON_DIST_DIR','AGLIT_VITE_BUILD_OUT_DIR','AGLIT_CONTROLLER_SERVICE_REVISION_BASELINE','AGLIT_DEPLOY_LOG_DIR','NX_CACHE_DIRECTORY']};node_options={'present':False,'memoryMiB':None,'qualified':True}
for field in raw[at:].split(b'\0'):
 key,separator,value=field.partition(b'=')
 if separator and key in [k.encode()for k in unsafe]:
  name=key.decode();assert not unsafe[name];unsafe[name]=True
 if separator and key==b'NODE_OPTIONS':
  assert not node_options['present'];node_options['present']=True
  match=re.fullmatch(rb'--max-old-space-size=([1-9][0-9]{0,5})',value)
  if value==b'':pass
  elif match and int(match.group(1))<=131072:node_options['memoryMiB']=int(match.group(1))
  else:node_options['qualified']=False
 if field.startswith(b'AGLIT_PACKAGE_OUTPUT_OPERATION='):assert not operation;operation=True
 for key in keys:
  if field.startswith(key+b'='):
   assert key not in seen;seen.add(key);value=field[len(key)+1:].decode('utf8','strict');assert 0<len(value)<=4096 and value.startswith('/')and not re.search(r'[\x00-\x1f\x7f]',value);paths[key.decode()]=value
assert n['occurrence'](v['pid'])==before
print(json.dumps({'owner':before,'paths':paths,'operationPresent':operation,'executableEnvironment':{'presence':unsafe,'nodeOptions':node_options}}))`;
 const r=spawnSync('/usr/bin/python3',['-c',script,path.join(__dirname,'package-output-native-custody.py'),publisher?'publisher':'ordinary'],{input:JSON.stringify(owner),encoding:'utf8',timeout:7000,maxBuffer:65536,stdio:['pipe','pipe','pipe'],env:{...Object.fromEntries(Object.entries(process.env).filter(([key])=>!['NODE_OPTIONS','NODE_PATH','PYTHONPATH','PYTHONHOME'].includes(key))),PYTHONDONTWRITEBYTECODE:'1',PYTHONNOUSERSITE:'1'}});need(!r.error&&!r.signal&&r.status===0&&!r.stderr,'Original capture reader environment unavailable');
 const value=JSON.parse(r.stdout);strictKeys(value,['owner','paths','operationPresent','executableEnvironment']);strictKeys(value.executableEnvironment,['presence','nodeOptions']);const e=value.executableEnvironment;strictKeys(e.presence,['NODE_PATH','PYTHONPATH','PYTHONHOME','AGLIT_RELEASE_PYTHON','AGLIT_DESKTOP_DIST_SOURCE','AGLIT_ELECTRON_DIST_DIR','AGLIT_VITE_BUILD_OUT_DIR','AGLIT_CONTROLLER_SERVICE_REVISION_BASELINE','AGLIT_DEPLOY_LOG_DIR','NX_CACHE_DIRECTORY']);strictKeys(e.nodeOptions,['present','memoryMiB','qualified']);need(Object.values(e.presence).every(v=>typeof v==='boolean')&&typeof e.nodeOptions.present==='boolean'&&typeof e.nodeOptions.qualified==='boolean'&&(e.nodeOptions.memoryMiB===null||Number.isSafeInteger(e.nodeOptions.memoryMiB)&&e.nodeOptions.memoryMiB>0&&e.nodeOptions.memoryMiB<=131072),'Closed native executable environment evidence required');controls.push({path:path.join(__dirname,'package-output-native-custody.py'),captureExecutableEnvironment:e});need(Object.values(e.presence).every(v=>v===false)&&e.nodeOptions.qualified,'Unknown capture reader preload/interpreter/source selector environment');need(equal(value.owner,owner)&&typeof value.operationPresent==="boolean"&&(executableOnly||value.operationPresent===false),'Conditional output reader remains protected');strictKeys(value.paths,['AGLIT_RELEASE_DIR','AGLIT_DEPLOY_WORK_DIR','AGLIT_PIPELINE_RUNNER_CONFIG','AGLIT_REMOTE_ACCESS_SOURCE_DIST_DIR','AGLIT_REMOTE_ACCESS_DIST_DIR','AGLIT_PIPELINE_NATIVE_RECOVERY_SOURCE',...(publisher?['AGLIT_NATIVE_ELICITATION_TYPESCRIPT','TMPDIR','TEMP','TMP']:[])]);for(const p of Object.values(value.paths))if(p!==null)exactPath(p);controls.push({path:path.join(__dirname,'package-output-native-custody.py'),captureReaderEnvironment:value});return value.paths;
}
function heldCaptureReaderPolicy(controls){
 const policy=require('./package-cd-capture-reader-policy.cjs'),held=readControl(path.join(__dirname,'package-cd-capture-reader-policy.cjs'),controls,{json:false,maximum:65536});
 need(held.source==="'use strict';\n// Dependency-only current-main metadata/worker input envelope.\nmodule.exports=Object.freeze("+JSON.stringify(policy)+");\n",'Cached capture policy differs from its original held source');
 strictKeys(policy,['kind','version','files','relayFiles','helperFiles','mainSha256','sourceCommit','dynamicImportEdges','publisherFiles','buildFiles']);
 need(policy.kind==='aglit-package-cd-capture-reader-policy-v1'&&policy.version===1&&equal(policy.dynamicImportEdges,[]),'Reviewed capture main import closure required');return policy;
}
function captureDependencyFiniteDelegation(row,home,context,component,controls,references,adoption,owners=[]){
 if(!captureDependencyComponent(context,component)||!['package-cd-finite-delegation','package-cd-finite-relay'].includes(row.invocationRole?.kind)||row.pid===undefined)return false;
 try{
  const root=sourceRoot(row.source),role=row.invocationRole,owner=owners.find(v=>v.pid===row.pid);strictKeys(role,['kind','configPath','targetId','packageWorker','reservationId'],role.kind==='package-cd-finite-relay'?['wrapperPath','stopFile','nodePath']:[]);need(owner&&owner.ppid===row.ppid,'Original capture reader occurrence required');nativeInvocationUnchanged(row,owner);
  need(row.basename==='package-cd.cjs'&&role.configPath===path.join(home,'.aglit-ai/package-cd/config.json')&&/^[a-z0-9][a-z0-9-]{0,63}$/.test(role.targetId),'Original finite capture coordinator required');
  const entry=readControl(row.source,controls,{json:false,maximum:2*1024**2});let profile=readerPolicy.packageCdFinite?.find(p=>p.files['packages/pipeline-app/scripts/package-cd.cjs']===entry.control.sha256),currentPolicy=null;
  if(!profile){currentPolicy=heldCaptureReaderPolicy(controls);if(currentPolicy.files['packages/pipeline-app/scripts/package-cd.cjs']?.includes(entry.control.sha256))profile={files:currentPolicy.files,relayFiles:currentPolicy.relayFiles,dynamicImportEdges:currentPolicy.dynamicImportEdges};}
  need(profile&&equal(profile.dynamicImportEdges,[]),'Unknown capture reader loaded closure');
  const hold=(relative,digests,predates)=>{const allowed=typeof digests==='string'?[digests]:digests;need(/^(?:scripts|packages)\/[A-Za-z0-9._/-]+\.(?:js|cjs|json)$/.test(relative)&&!relative.split('/').includes('..')&&Array.isArray(allowed)&&allowed.length>=1&&allowed.length<=2&&allowed.every(v=>SHA.test(v)),'Closed finite capture source versions required');const c=readControl(path.join(root,relative),controls,{json:false,maximum:2*1024**2});need(allowed.includes(c.control.sha256)&&(!predates||sourcePredatesOccurrence(c.control,owner)),'Finite capture source is changed or unreviewed');};
  const relay=role.kind==='package-cd-finite-relay';need(row.nativeScriptTokenIndex===(relay?8:1),'Original finite capture argument grammar differs');
  if(relay){need(role.wrapperPath===path.join(root,'scripts/deploy/with-heavy-deploy-lease.js')&&object(row.readerEnvironmentPresence)&&equal(Object.keys(row.readerEnvironmentPresence),['AGLIT_PACKAGE_OUTPUT_OPERATION'])&&row.readerEnvironmentPresence.AGLIT_PACKAGE_OUTPUT_OPERATION===false,'Unknown conditional relay reader');for(const [relative,digests]of Object.entries(profile.relayFiles))hold(relative,digests,true);}
  for(const [relative,digests]of Object.entries(profile.files))hold(relative,digests,!relay);
  if(currentPolicy)hold('scripts/deploy/package-release-inputs.cjs',currentPolicy.helperFiles['scripts/deploy/package-release-inputs.cjs'],!relay);
  const config=readControl(role.configPath,controls),p=projectKnownAuthority('package-cd-config',config.value,{...config.control,cdCapturedProjected:true});need(p.complete&&(relay||sourcePredatesOccurrence(config.control,owner)),'Original loaded capture selector changed');
  const targets=config.value.targets.filter(t=>(!t.platform||t.platform==='darwin')&&t.id===role.targetId);need(targets.length===1&&['packages/desktop-app','packages/host-app'].includes(targets[0].package),'Unknown finite capture package owner');
  const target=targets[0];need((target.buildScript??'build')==='build'&&(target.rootScriptScope===undefined||['all','inputs'].includes(target.rootScriptScope))&&Array.isArray(target.stages)&&target.stages.length>0&&target.stages.every(s=>['canary','verify-canary','default','verify-production'].includes(s))&&new Set(target.stages).size===target.stages.length,'Unknown custom capture build or stage script');
  if(role.packageWorker!==null)need(role.packageWorker===path.posix.basename(target.package)&&role.reservationId===null,'Finite capture worker differs');else need(role.reservationId===null||UUID.test(role.reservationId),'Finite capture reservation differs');
  const scopes=[root,role.configPath,...controllerSourceControls(config.value,config.control,controls,references)],freshBuild=require('../../packages/pipeline-app/scripts/package-cd-build-current.cjs');let journal;
  try{journal=freshBuild.createBuildJournal(config.value.stateDirectory,true);for(const t of config.value.targets){const current=freshBuild.context(config.value,t,journal);scopes.push(exactPath(t.directory),exactPath(current.target.directory));if(journal?.closedDependencyCaptures){const closed=journal.closedDependencyCaptures(t.id,{beforeSequence:1});if(closed?.donorRequestId)scopes.push(path.join(config.value.stateDirectory,'build-attempts',t.id,closed.donorRequestId,'source'));}}}finally{journal?.close();}
  const selectors=captureReaderEnvironment(owner,controls);for(const [key,p]of Object.entries(selectors))if(p!==null){if(key==='AGLIT_PIPELINE_RUNNER_CONFIG')need(p===captureDependencyContexts.get(context).pipelinePath,'Unknown inherited Pipeline configuration');if(key==='AGLIT_PIPELINE_NATIVE_RECOVERY_SOURCE')throw Error('Inherited native recovery code requires separate source qualification');scopes.push(p);}
  if(relay)scopes.push(exactPath(role.stopFile),exactPath(role.nodePath));admitFiniteScopeRoutes(scopes,controls);const disjoint=fixedScope([...new Set(scopes)],component,{...config.control,authorityKind:'verified-capture-dependency-coordinator'},references);nativeInvocationUnchanged(row,owner);
  controls.push({path:row.source,verifiedFiniteReaderRole:'capture-dependency-package-cd',sourceClosureSha256:hash(JSON.stringify(profile)),actualOccurrence:owner,configurationSha256:config.control.sha256,targetId:target.id,loadedParentOnly:!relay,futureCommandsRunFromExplicitTargetSources:true,currentAndDonorPathsRetained:true,captureDependenciesOnly:true,candidateInputScopeDisjoint:disjoint});return disjoint;
 }catch(error){controls.push({path:row.source,captureDependencyRoleUnqualified:true,reason:String(error.message).slice(0,180)});return false;}
}

function captureDependencyGraphInputs(source,control,controls,references){
 const modules=path.join(exactPath(source),'node_modules');files.canonical(modules);let s;try{s=fs.lstatSync(modules,{bigint:true});}catch(error){if(error.code==='ENOENT'){controls.push({path:modules,captureCurrentDependenciesAbsent:true});return;}throw error;}
 ref(references,{...control,authorityKind:'current-capture-dependency-graph'},'current-or-donor-dependencies',modules);
 if(s.isSymbolicLink()){const resolved=resolveReference(modules,controls,controls.budget?.deadline??Date.now()+3000);ref(references,control,'current-dependency-native-link',resolved);return;}
 need(s.isDirectory(),'Unknown current dependency graph entry');
 const metadata=readControl(path.join(modules,'.modules.yaml'),controls,{optional:true,maximum:4*1024**2}),workspace=readControl(path.join(modules,'.pnpm-workspace-state-v1.json'),controls,{optional:true,maximum:4*1024**2});
 // Before installation neither file exists. A partially published/unknown
 // graph stays protected rather than being guessed to have no old inputs.
 if(!metadata&&!workspace)return;
 need(metadata&&workspace&&metadata.value.layoutVersion===5&&object(workspace.value.projects)&&Object.keys(workspace.value.projects).length<=128&&(metadata.value.nodeLinker==='hoisted'||metadata.value.nodeLinker==='isolated'&&metadata.value.packageManager==='pnpm@12.6.0'&&workspace.value.settings?.nodeLinker==='isolated'),'Unknown current PNPM dependency input contract');
 for(const k of ['storeDir','virtualStoreDir']){const p=metadata.value[k];need(typeof p==='string'&&p.length>0&&p.length<=4096&&!/[\x00-\x1f\x7f]/.test(p),'Unknown current PNPM input location');const input=path.isAbsolute(p)?exactPath(p):path.resolve(modules,p);ref(references,metadata.control,'current-pnpm-'+k,input);}
 for(const directory of Object.keys(workspace.value.projects)){exactPath(directory);ref(references,workspace.control,'current-pnpm-workspace-project',directory);}
}
function captureCurrentPackageMode(row,home,context,component,controls,references,owners=[]){
 if(!captureDependencyComponent(context,component)||row.invocationRole?.kind!=='capture-package-cd-mode'||row.pid===undefined)return false;
 try{
  const role=row.invocationRole,root=sourceRoot(row.source),owner=owners.find(v=>v.pid===row.pid);strictKeys(role,['kind','configPath','mode','value','relay'],role.relay?['wrapperPath','stopFile','nodePath']:[]);
  need(owner&&owner.ppid===row.ppid&&row.basename==='package-cd.cjs'&&role.configPath===path.join(home,'.aglit-ai/package-cd/config.json'),'Original capture-mode native owner required');nativeInvocationUnchanged(row,owner);
  need(['controller-generation','dispatch-reserved','package-worker'].includes(role.mode)&&typeof role.relay==='boolean','Closed capture-native argument mode required');need(role.mode==='package-worker'?['desktop-app','host-app','public-api','web-app','model-proxy-service','mobile-app'].includes(role.value):UUID.test(role.value),'Closed capture-native mode value required');need(!role.relay||role.mode==='dispatch-reserved','Unknown capture mode relay');need(row.nativeScriptTokenIndex===(role.relay?8:1),'Original capture mode argv position changed');
  const policy=heldCaptureReaderPolicy(controls);
  const filesToCheck=role.relay?policy.relayFiles:policy.files;for(const [relative,digests]of Object.entries(filesToCheck)){need(/^(?:scripts|packages)\/[A-Za-z0-9._/-]+\.(?:js|cjs|json)$/.test(relative)&&!relative.split('/').includes('..')&&Array.isArray(digests)&&digests.length>=1&&digests.length<=2&&digests.every(v=>SHA.test(v)),'Closed capture reader source versions required');const c=readControl(path.join(root,relative),controls,{json:false,maximum:2*1024**2});need(digests.includes(c.control.sha256)&&sourcePredatesOccurrence(c.control,owner),'Capture loaded source is changed or unreviewed');}
  // A relay has not loaded main. Future main bytes are checked independently;
  // only the actual wrapper/helper closure is asserted to predate its owner.
  if(role.relay){need(role.wrapperPath===path.join(root,'scripts/deploy/with-heavy-deploy-lease.js'),'Exact capture relay wrapper required');for(const [relative,digests]of Object.entries(policy.files)){const c=readControl(path.join(root,relative),controls,{json:false,maximum:2*1024**2});need(digests.includes(c.control.sha256),'Future capture source changed');}}
  const config=readControl(role.configPath,controls),v=config.value;need(projectKnownAuthority('package-cd-config',v,{...config.control,cdCapturedProjected:true}).complete&&sourcePredatesOccurrence(config.control,owner),'Original loaded capture configuration changed');
  let targets=v.targets.filter(t=>!t.platform||t.platform==='darwin');if(role.mode==='package-worker')targets=targets.filter(t=>path.posix.basename(t.package)===role.value);need(targets.length>0&&targets.length<=32,'Original capture mode selected no configured target');
  const known={ 'packages/desktop-app':['build',['canary','verify-canary','default','verify-production']], 'packages/host-app':['build',['canary','verify-canary','default','verify-production']], 'packages/public-api':['build:raw',['default','verify-production']], 'packages/web-app':['build',['default','verify-production']], 'packages/model-proxy-service':['build',['default','verify-production']], 'packages/mobile-app':[(t=>t.id==='mobile-ios'?'build:ios':t.id==='mobile-android'?'build:android':null),['testflight','internal','production','verify-production']] };
  for(const t of targets){const k=known[t.package],script=typeof k?.[0]==='function'?k[0](t):k?.[0];need(script&&(t.buildScript??'build')===script&&['all','inputs'].includes(t.rootScriptScope??'all')&&Array.isArray(t.stages)&&t.stages.length>0&&t.stages.every(x=>k[1].includes(x))&&new Set(t.stages).size===t.stages.length,'Custom capture scripts or stages require their own source-input contract');}
  // These fixed lazy imports are reachable only in the selected branches.
  // The source-retention helper performs original controller metadata/verified
  // janitor coordination; it does not select an arbitrary dependency source.
  const lazy=Object.entries(policy.helperFiles).filter(([relative])=>relative.endsWith('package-release-inputs.cjs')?targets.some(t=>['packages/desktop-app','packages/host-app'].includes(t.package)):role.mode==='controller-generation');
  for(const [relative,digests]of lazy){need(Array.isArray(digests)&&digests.length>0&&digests.length<=2&&digests.every(x=>SHA.test(x)),'Reviewed reachable helper versions required');const c=readControl(path.join(root,relative),controls,{json:false,maximum:2*1024**2});need(digests.includes(c.control.sha256)&&sourcePredatesOccurrence(c.control,owner),'Reachable capture helper changed or was loaded after its native owner');}
  const scopes=[root,role.configPath,...controllerSourceControls(v,config.control,controls,references)],build=require('../../packages/pipeline-app/scripts/package-cd-build-current.cjs');let journal;
  try{journal=build.createBuildJournal(v.stateDirectory,true);for(const target of targets){const current=build.context(v,target,journal);for(const source of new Set([target.directory,current.target.directory])){scopes.push(exactPath(source));captureDependencyGraphInputs(source,config.control,controls,references);}if(build.supported(v,target)){const projection=journal.closedDependencyCaptures(target.id,{beforeSequence:1});if(projection?.donorRequestId){const source=path.join(v.stateDirectory,'build-attempts',target.id,projection.donorRequestId,'source');scopes.push(source);captureDependencyGraphInputs(source,config.control,controls,references);}}}}finally{journal?.close();}
  const selectors=captureReaderEnvironment(owner,controls);for(const [key,p]of Object.entries(selectors))if(p!==null){if(key==='AGLIT_PIPELINE_RUNNER_CONFIG')need(p===captureDependencyContexts.get(context).pipelinePath,'Unknown inherited capture Pipeline configuration');if(key==='AGLIT_PIPELINE_NATIVE_RECOVERY_SOURCE')throw Error('Native recovery source requires an independent captured-input contract');scopes.push(p);}
  if(role.relay)scopes.push(exactPath(role.stopFile),exactPath(role.nodePath));admitFiniteScopeRoutes(scopes,controls);const disjoint=fixedScope([...new Set(scopes)],component,{...config.control,authorityKind:'verified-current-capture-package-mode'},references);nativeInvocationUnchanged(row,owner);
  controls.push({path:row.source,verifiedCaptureDependencyReaderMode:role.mode,actualOccurrence:owner,sourceClosureSha256:hash(JSON.stringify(policy)),configurationSha256:config.control.sha256,targets:targets.map(t=>t.id).sort(),loadedMainByRelay:false,captureDependenciesOnly:true,currentAndDonorPathsRetained:true,candidateInputScopeDisjoint:disjoint});return disjoint;
 }catch(error){controls.push({path:row.source,currentCaptureModeUnqualified:true,reason:String(error.message).slice(0,200)});return false;}
}

// The publisher is a reader of its source/compiler and explicit saved/staged
// inputs. This dependency-only certificate grants no artifact retirement.
function capturePublisherCompiler(root,owner,controls){
 const packageRoot=path.join(root,'node_modules/typescript'),entry=path.join(packageRoot,'lib/typescript.js');files.canonical(packageRoot);files.canonical(entry);
 const resolved=require('node:module').createRequire(path.join(root,'scripts/deploy/verify-native-elicitation.cjs')).resolve('typescript');need(resolved===entry,'Unknown default publisher compiler resolution');
 const pkg=readControl(path.join(packageRoot,'package.json'),controls,{maximum:65536});need(pkg.control.sha256==='822ef7ca6452205657b6288b066481ecf508bfbf43455d715cf7d3ec457561e6'&&pkg.value.name==='typescript'&&pkg.value.version==='5.9.3'&&pkg.value.main==='./lib/typescript.js'&&sourcePredatesOccurrence(pkg.control,owner),'Unknown or post-start publisher compiler package');
 const named=fs.lstatSync(entry,{bigint:true});need(named.isFile()&&named.nlink===1n&&named.uid===BigInt(owner.uid)&&!(named.mode&0o022n)&&named.size===9112572n&&named.size<=12n*1024n**2n,'Unknown publisher compiler entry');
 // One fixed known large compiler uses bounded streaming, not a retained body
 // or an increase to the 16 MiB JSON/source byte budget.
 const fd=fs.openSync(entry,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK),h=require('node:crypto').createHash('sha256'),chunk=Buffer.alloc(65536);let total=0;
 try{need(equal(stamp(fs.fstatSync(fd,{bigint:true})),stamp(named)),'Publisher compiler changed opening');for(;;){need(!controls.budget||Date.now()<controls.budget.deadline,'Publisher compiler inspection deadline');const n=fs.readSync(fd,chunk,0,chunk.length,null);if(!n)break;total+=n;need(total<=12*1024**2,'Publisher compiler stream bound');h.update(chunk.subarray(0,n));}need(BigInt(total)===named.size&&equal(stamp(fs.fstatSync(fd,{bigint:true})),stamp(named))&&equal(stamp(fs.lstatSync(entry,{bigint:true})),stamp(named)),'Publisher compiler changed reading');}finally{fs.closeSync(fd);}
 const control={path:entry,sha256:h.digest('hex'),native:stamp(named),fixedCompilerStreamBytes:total};need(control.sha256==='3ae902c92cc44dace175c0e69e13a4b0899f6983c6121d76b9ab8dd5795e7675'&&sourcePredatesOccurrence(control,owner),'Unknown or post-start publisher compiler bytes');need(!controls.budget||controls.length<controls.budget.maximumControls,'Compiler control count bound');controls.push(control);return packageRoot;
}
function capturePublisherInputs(row,home,controls,references,owners=[]){
 need(row?.invocationRole?.kind==='capture-package-publisher'&&Number.isSafeInteger(row.pid)&&row.pid>1,'Exact native publisher input reader required');
  const role=row.invocationRole,root=sourceRoot(row.source),owner=owners.find(v=>v.pid===row.pid);strictKeys(role,['kind','mode'],['packageName','directory','source','version','channel','input','authority']);need(owner&&owner.ppid===row.ppid&&row.basename==='github-package-release.cjs'&&row.source===path.join(root,'scripts/deploy/github-package-release.cjs')&&row.nativeScriptTokenIndex===1,'Original native publisher owner required');nativeInvocationUnchanged(row,owner);
  const policy=require('./package-cd-capture-reader-policy.cjs'),held=readControl(path.join(__dirname,'package-cd-capture-reader-policy.cjs'),controls,{json:false,maximum:65536});need(held.source==="'use strict';\n// Dependency-only current-main metadata/worker input envelope.\nmodule.exports=Object.freeze("+JSON.stringify(policy)+");\n"&&object(policy.publisherFiles),'Original fixed publisher profile required');
  for(const [relative,digest]of Object.entries(policy.publisherFiles)){const digests=Array.isArray(digest)?digest:[digest];need(/^scripts\/deploy\/[A-Za-z0-9._-]+\.(?:js|cjs|py|json)$/.test(relative)&&digests.length>=1&&digests.length<=2&&digests.every(x=>SHA.test(x)),'Closed publisher source closure required');if(Array.isArray(digest))need(equal(digests,relative==='scripts/deploy/github-package-release.cjs'?FAILED_STAGE_INPUT_COMPAT['github-existing-publication-input']:relative==='scripts/deploy/package-publication-stage.cjs'?FAILED_STAGE_INPUT_COMPAT['github-publication-input']:null),'Only exact two reviewed failure-cleanup sources may vary');const c=readControl(path.join(root,relative),controls,{json:false,maximum:2*1024**2});need(digests.includes(c.control.sha256)&&sourcePredatesOccurrence(c.control,owner),'Publisher source changed after native start');}
  const selectors=captureReaderEnvironment(owner,controls,{publisher:true}),scopes=[root,path.join(root,'release'),path.join(home,'.aglit-ai/release-artifacts/.package-publication-staging')];
  // The inspector deliberately passes this path but no build/recovery source
  // override to its native compiler. An override remains an explicit pin and
  // an unknown executable contract; it is never silently ignored.
  if(selectors.AGLIT_NATIVE_ELICITATION_TYPESCRIPT!==null){ref(references,{path:row.source,authorityKind:'publisher-compiler-override'},'unqualified-native-compiler',selectors.AGLIT_NATIVE_ELICITATION_TYPESCRIPT);throw Error('Publisher compiler override requires its own reviewed source contract');}
  const compiler=capturePublisherCompiler(root,owner,controls);scopes.push(compiler);
  for(const [key,p]of Object.entries(selectors))if(p!==null){if(key==='AGLIT_PIPELINE_NATIVE_RECOVERY_SOURCE')throw Error('Publisher inherited recovery selector remains unknown');if(['TMPDIR','TEMP','TMP'].includes(key)){const original=path.resolve(p),resolved=resolveReference(original,controls,controls.budget?.deadline??Date.now()+3000);ref(references,{path:row.source,authorityKind:'publisher-native-temporary-directory'},'native-temp-alias',original);scopes.push(resolved);}else scopes.push(p);}
  if(['deploy','publish','verify'].includes(role.mode)){need(['desktop-app','host-app'].includes(role.packageName)&&SOURCE.test(role.source)&&/^\d+\.\d+\.\d+$/.test(role.version)&&['stable','canary'].includes(role.channel),'Closed native publisher arguments required');scopes.push(exactPath(role.directory));}
  else{
   need(['native-verify','native-write'].includes(role.mode),'Unknown native publication child');const inputFile=exactPath(role.input),input=readControl(inputFile,controls,{maximum:65536}),v=input.value;
   strictKeys(v,['kind','operationId','package','channel','platform','source','version','receiptSha256','sourceRoot','directory','stageEvidence','stageEvidenceSha256','receipt']);need(v.kind==='aglit-native-package-publication-v1'&&UUID.test(v.operationId)&&v.sourceRoot===root&&v.platform==='mac'&&['desktop-app','host-app'].includes(v.package)&&SOURCE.test(v.source)&&SHA.test(v.receiptSha256)&&SHA.test(v.stageEvidenceSha256)&&['stable','canary'].includes(v.channel)&&/^\d+\.\d+\.\d+$/.test(v.version),'Original native publication input differs');
   const workspace=path.join(root,'release','github-stage-'+v.operationId),capsule=path.join(home,'.aglit-ai/release-artifacts/.package-publication-staging',v.operationId);need(inputFile===path.join(workspace,'publication-input.json')&&v.directory===path.join(workspace,'artifacts')&&v.stageEvidence===path.join(capsule,'operation.json'),'Original publication paths differ');const evidence=readControl(v.stageEvidence,controls,{maximum:1048576}),stage=evidence.value;need(evidence.control.sha256===v.stageEvidenceSha256&&stage.kind==='aglit-package-publication-stage-v1'&&stage.version===1&&stage.id===v.operationId&&stage.sourceRoot===root&&stage.workspace===workspace&&stage.output===v.directory&&stage.requestedSource===v.source&&stage.packageName===v.package&&stage.platform==='mac','Original publication stage differs');scopes.push(workspace,capsule,exactPath(stage.originalDirectory));
   if(role.mode==='native-write'){need(role.authority===path.join(workspace,'publication-authority.json'),'Original publication authority differs');scopes.push(role.authority);}
  }
  admitFiniteScopeRoutes(scopes,controls);nativeInvocationUnchanged(row,owner);const sourceContractSha256=hash(JSON.stringify(policy.publisherFiles));controls.push({path:row.source,verifiedCapturePublisherMode:role.mode,actualOccurrence:owner,sourceClosureSha256:sourceContractSha256,compilerPackage:compiler,explicitInputScopeOnly:true});return {scopes:[...new Set(scopes)],sourceContractSha256};
}
function capturePublisherMode(row,home,context,component,controls,references,owners=[]){
 if(!captureDependencyComponent(context,component)||row.invocationRole?.kind!=='capture-package-publisher'||row.pid===undefined)return false;
 try{const result=capturePublisherInputs(row,home,controls,references,owners);return fixedScope(result.scopes,component,{path:row.source,sha256:result.sourceContractSha256,authorityKind:'verified-capture-publisher-inputs'},references);}catch(error){controls.push({path:row.source,capturePublisherUnqualified:true,reason:String(error.message).slice(0,200)});return false;}
}
function capturePublisherClassify(args,source){
 need(Array.isArray(args)&&args.every(a=>typeof a==='string'&&a.length<=4096&&!/[\x00-\x1f\x7f]/.test(a))&&args.length>=3&&path.isAbsolute(args[0])&&path.basename(args[0])==='node'&&args[1]===source,'Exact native publisher argv required');const tail=args.slice(2);
 if(['--native-verify','--native-write'].includes(tail[0])){need(tail.length===(tail[0]==='--native-verify'?2:3)&&tail.slice(1).every(p=>path.isAbsolute(p)),'Exact native publication child paths required');return {kind:'capture-package-publisher',mode:tail[0].slice(2),input:tail[1],...(tail.length===3?{authority:tail[2]}:{})};}
 need(['desktop-app','host-app'].includes(tail[0])&&tail.length%2===1,'Exact native publisher package required');const options={};for(let i=1;i<tail.length;i+=2){const k=tail[i],v=tail[i+1];need(['--mode','--platform','--release-dir','--source','--version','--channel','--windows-signing-policy'].includes(k)&&!Object.hasOwn(options,k),'Unknown or duplicate native publisher option');options[k]=v;}
 need(['deploy','publish','verify'].includes(options['--mode']??'deploy')&&options['--platform']==='mac'&&path.isAbsolute(options['--release-dir']??'')&&SOURCE.test(options['--source']??'')&&/^\d+\.\d+\.\d+$/.test(options['--version']??'')&&['stable','canary'].includes(options['--channel']??'stable')&&(options['--windows-signing-policy']??'signed')==='signed','Closed native publisher contract required');return {kind:'capture-package-publisher',mode:options['--mode']??'deploy',packageName:tail[0],directory:options['--release-dir'],source:options['--source'],version:options['--version'],channel:options['--channel']??'stable'};
}
function capturePublisherInvocation(row,owner,controls){
 const script=String.raw`import json,sys,runpy,ctypes,struct,re,hashlib
v=json.load(sys.stdin);n=runpy.run_path(sys.argv[1],run_name='publisher_argv_observer');before=n['occurrence'](v['owner']['pid']);assert before==v['owner']
lib=ctypes.CDLL(None,use_errno=True);mib=(ctypes.c_int*3)(1,49,before['pid']);size=ctypes.c_size_t();assert lib.sysctl(mib,3,None,ctypes.byref(size),None,0)==0 and 4<size.value<=1048576
buf=ctypes.create_string_buffer(size.value);assert lib.sysctl(mib,3,buf,ctypes.byref(size),None,0)==0;raw=buf.raw[:size.value];argc=struct.unpack_from('=i',raw)[0];assert 0<argc<=64;at=raw.find(b'\0',4);assert at>=4
while at<len(raw)and raw[at]==0:at+=1
args=[]
for _ in range(argc):
 end=raw.find(b'\0',at);assert end>=at;args.append(raw[at:end].decode('utf8','strict'));at=end+1
assert all(len(a)<=4096 and not re.search(r'[\x00-\x1f\x7f]',a)for a in args);digest=hashlib.sha256(json.dumps(args,separators=(',',':'),ensure_ascii=False).encode()).hexdigest();assert digest==v['argvSha256'];assert n['occurrence'](before['pid'])==before
print(json.dumps({'owner':before,'argv':args,'argvSha256':digest}))`;
 need(SHA.test(row.nativeArgvSha256||''),'Original native publisher argv digest required');const r=spawnSync('/usr/bin/python3',['-c',script,path.join(__dirname,'package-output-native-custody.py')],{input:JSON.stringify({owner,argvSha256:row.nativeArgvSha256}),encoding:'utf8',timeout:7000,maxBuffer:65536,env:{...Object.fromEntries(Object.entries(process.env).filter(([k])=>!['NODE_OPTIONS','NODE_PATH','PYTHONPATH','PYTHONHOME'].includes(k))),PYTHONDONTWRITEBYTECODE:'1',PYTHONNOUSERSITE:'1'}});need(!r.error&&!r.signal&&r.status===0&&!r.stderr,'Original publisher kernel argv unavailable');const v=JSON.parse(r.stdout);strictKeys(v,['owner','argv','argvSha256']);need(lifecycle.sameOccurrence(v.owner,owner)&&v.argvSha256===row.nativeArgvSha256,'Original publisher argv occurrence changed');const role=capturePublisherClassify(v.argv,row.source);controls.push({path:row.source,publisherNativeArgvSha256:v.argvSha256,actualOccurrence:owner,verifiedPublisherMode:role.mode});return {...row,nativeScriptTokenIndex:1,invocationRole:role};
}
function inspectCapturePublisherInputs({nativeReader,home}){
 exactPath(home);need(process.platform==='darwin'&&home===fs.realpathSync(require('node:os').userInfo().homedir),'Original native publisher device home required');const controls=[],references=[];Object.defineProperty(controls,'budget',{value:{deadline:Date.now()+30000,maximumControls:4096,maximumBytes:16*1024**2,bytes:0,captureDependency:true,byteIdentities:new Set()}});
 try{need(nativeReader?.basename==='github-package-release.cjs'&&Number.isSafeInteger(nativeReader.pid)&&nativeReader.pid>1,'Exact native publisher reader required');const owner=lifecycle.occurrence(nativeReader.pid);need(owner.uid===process.getuid()&&owner.ppid===nativeReader.ppid&&lifecycle.sameOccurrence(owner,nativeReader.nativeOccurrence),'Original publisher occurrence changed');nativeInvocationUnchanged(nativeReader,owner);const row=capturePublisherInvocation(nativeReader,owner,controls),result=capturePublisherInputs(row,home,controls,references,[owner]);return {kind:'aglit-capture-publisher-inputs-readonly-v1',complete:true,...result,controls,references,deletionAuthorized:false};}catch(error){return {kind:'aglit-capture-publisher-inputs-readonly-v1',complete:false,scopes:[],controls,references,reason:String(error.message).slice(0,240),deletionAuthorized:false};}
}

// A build reader is admitted only from its own native invocation and original
// allocation. Relays retain their own loaded entry; their child is future code.
function captureBuildClassify(root,argv){
 need(Array.isArray(argv)&&argv.every(v=>typeof v==='string'&&v.length<=4096&&!/[\x00-\x1f\x7f]/.test(v))&&argv.length>=2&&path.isAbsolute(argv[0])&&path.basename(argv[0])==='node','Closed original BUILD argv required');
 const node=argv[0],builder=path.join(root,'scripts/deploy/build-github-package.cjs'),heavy=path.join(root,'scripts/deploy/with-heavy-deploy-lease.js'),low=path.join(root,'scripts/dev/low-resource-run.js'),group=path.join(root,'scripts/deploy/package-output-native-group.cjs'),deploy=path.join(root,'packages/desktop-app/scripts/deploy.js'),tail=['--inside','desktop-app','mac'];
 if(argv[1]===builder&&equal(argv.slice(2),tail))return {kind:'inside-builder',loadedEntry:builder};
 if(argv[1]===deploy&&equal(argv.slice(2),['--build-only','--no-bump','--no-pull','--skip-startup-cleanup','--skip-checks','--sign']))return {kind:'local-package-deployer',loadedEntry:deploy};
 if(argv[1]===low&&equal(argv.slice(2),['--',node,builder,...tail]))return {kind:'low-resource-relay',loadedEntry:low};
 if(argv[1]===heavy&&equal(argv.slice(2),['--label','github-package-build','--wait-ms','60000','--',node,low,'--',node,builder,...tail]))return {kind:'heavy-build-relay',loadedEntry:heavy};
 if(argv[1]===group&&argv[2]==='heavy'&&UUID.test(argv[3])&&equal(argv.slice(4),[node,low,'--',node,builder,...tail]))return {kind:'native-group-relay',loadedEntry:group,groupId:argv[3]};
 throw Error('Unsupported native BUILD child/relay/package/platform/flags');
}
const CAPTURE_BUILD_PATHS=['AGLIT_RELEASE_DIR','AGLIT_DEPLOY_CONFIG_ROOT','AGLIT_DEPLOY_WORK_DIR','AGLIT_PIPELINE_RUNNER_CONFIG','AGLIT_REMOTE_ACCESS_SOURCE_DIST_DIR','AGLIT_REMOTE_ACCESS_DIST_DIR','AGLIT_PIPELINE_NATIVE_RECOVERY_SOURCE','AGLIT_DEPLOY_LOG_DIR','AGLIT_VITE_BUILD_OUT_DIR','AGLIT_ELECTRON_DIST_DIR','AGLIT_DESKTOP_DIST_SOURCE','AGLIT_CONTROLLER_SERVICE_REVISION_BASELINE','NX_CACHE_DIRECTORY','AGLIT_HEAVY_DEPLOY_LOCK_ROOT','AGLIT_LOW_RESOURCE_LOCK_ROOT','TMPDIR','TEMP','TMP','CSC_KEYCHAIN','AGLIT_MANAGED_MAC_CODE_SIGN_KEYCHAIN','PNPM_HOME','HOME','PATH','AGLIT_DEV_ELECTRON_USER_DATA_PATH','AGLIT_DEV_USER_DATA_PATH','AGLIT_ELECTRON_USER_DATA_PATH','AGLIT_USER_DATA_PATH','GCP_SIGNING_CERT_PATH'];
const CAPTURE_BUILD_UNSUPPORTED=['NODE_PATH','PYTHONPATH','PYTHONHOME','AGLIT_RELEASE_PYTHON','AGLIT_NATIVE_ELICITATION_TYPESCRIPT','AGLIT_TAR_PATH','AGLIT_DEPLOY_SOURCE_GIT_ROOT','AGLIT_DEPLOY_SOURCE_MANIFEST','AGLIT_PIPELINE_CANDIDATE_DIR','AGLIT_MANAGED_EXTENSION_REVISION_RECEIPT','AGLIT_MANAGED_LINUX_SOURCE_APP','AGLIT_MANAGED_LINUX_DIST_ELECTRON_DIR','AGLIT_MANAGED_WINDOWS_DIST_ELECTRON_DIR','AGLIT_MANAGED_WINDOWS_FULL_APP_PATH','CSC_INSTALLER_LINK','CSC_INSTALLER_KEY_PASSWORD','CSC_LINK','WIN_CSC_LINK','CSC_KEY_PASSWORD','WIN_CSC_KEY_PASSWORD','AGLIT_MANAGED_DEVICES_SECRETS_ROOT'];
function captureBuildObservation(row,owner,root,controls){
 const script=String.raw`import json,sys,runpy,ctypes,struct,re,hashlib,subprocess
from pathlib import Path
v=json.load(sys.stdin);n=runpy.run_path(sys.argv[1],run_name='capture_build_observer');before=n['occurrence'](v['owner']['pid']);assert before==v['owner'];pid=before['pid']
lib=ctypes.CDLL(None,use_errno=True);mib=(ctypes.c_int*3)(1,49,pid);size=ctypes.c_size_t();assert lib.sysctl(mib,3,None,ctypes.byref(size),None,0)==0 and 4<size.value<=2*1024**2
buf=ctypes.create_string_buffer(size.value);assert lib.sysctl(mib,3,buf,ctypes.byref(size),None,0)==0;raw=buf.raw[:size.value];argc=struct.unpack_from('=i',raw)[0];assert 0<argc<=64;at=raw.find(b'\0',4);assert at>=4
while at<len(raw)and raw[at]==0:at+=1
args=[]
for _ in range(argc):
 end=raw.find(b'\0',at);assert end>=at;args.append(raw[at:end].decode('utf8','strict'));at=end+1
assert all(len(a)<=4096 and not re.search(r'[\x00-\x1f\x7f]',a)for a in args);digest=hashlib.sha256(json.dumps(args,separators=(',',':'),ensure_ascii=False).encode()).hexdigest();assert digest==v['argvSha256'];original=list(args);cwd=None
if len(args)>1 and not args[1].startswith('/'):
 def current_cwd():
  r=subprocess.run(['/usr/sbin/lsof','-n','-P','-a','-p',str(pid),'-d','cwd','-Fn'],capture_output=True,text=True,timeout=3);assert r.returncode==0 and not r.stderr;names=[x[1:]for x in r.stdout.splitlines()if x.startswith('n')];assert len(names)==1 and names[0].startswith('/');return names[0]
 cwd=current_cwd();resolved=Path(cwd)/args[1];assert resolved.resolve()==resolved and resolved==Path(v['root'])/'packages/desktop-app/scripts/deploy.js'and current_cwd()==cwd;args[1]=str(resolved)
paths={k:None for k in v['paths']};unsupported={k:False for k in v['unsupported']};special={k:None for k in ['AGLIT_PACKAGE_BUILD_RESERVATION','AGLIT_PACKAGE_OUTPUT_OPERATION','AGLIT_PACKAGE_OUTPUT_GROUP','AGLIT_PACKAGE_CD_SOURCE_COMMIT','AGLIT_PIPELINE_SOURCE_COMMIT']};nonce=None;seen=set();memory={'present':False,'qualified':True,'memoryMiB':None}
for field in raw[at:].split(b'\0'):
 key,sep,value=field.partition(b'=')
 if not sep:continue
 name=key.decode('ascii','ignore')
 if name not in paths and name not in unsupported and name not in special and name not in ['NODE_OPTIONS','AGLIT_PACKAGE_OUTPUT_EXECUTION_NONCE']:continue
 assert name not in seen;seen.add(name)
 if name in paths:
  text=value.decode('utf8','strict');assert 0<len(text)<=4096 and not re.search(r'[\x00-\x1f\x7f]',text);paths[name]=text
 elif name in unsupported:unsupported[name]=True
 elif name=='NODE_OPTIONS':
  memory['present']=True;m=re.fullmatch(rb'--max-old-space-size=([1-9][0-9]{0,5})',value)
  if value==b'':pass
  elif m and int(m.group(1))<=131072:memory['memoryMiB']=int(m.group(1))
  else:memory['qualified']=False
 elif name=='AGLIT_PACKAGE_OUTPUT_EXECUTION_NONCE':nonce=hashlib.sha256(value).hexdigest()
 elif name in ['AGLIT_PACKAGE_BUILD_RESERVATION','AGLIT_PACKAGE_OUTPUT_OPERATION']:
  assert len(value)<=16384;r=json.loads(value);assert set(r)=={'evidence','id','sha256'};special[name]=r
 else:
  text=value.decode('ascii','strict');assert re.fullmatch(r'[a-f0-9-]{36}|[a-f0-9]{40}',text);special[name]=text
assert n['occurrence'](pid)==before
print(json.dumps({'owner':before,'argv':args,'originalArgvSha256':digest,'nativeCwd':cwd,'paths':paths,'unsupportedPresence':unsupported,'special':special,'executionNonceSha256':nonce,'nodeOptions':memory}))`;
 const r=spawnSync('/usr/bin/python3',['-c',script,path.join(__dirname,'package-output-native-custody.py')],{input:JSON.stringify({owner,root,argvSha256:row.nativeArgvSha256,paths:CAPTURE_BUILD_PATHS,unsupported:CAPTURE_BUILD_UNSUPPORTED}),encoding:'utf8',timeout:10000,maxBuffer:65536,stdio:['pipe','pipe','pipe'],env:{...Object.fromEntries(Object.entries(process.env).filter(([key])=>!['NODE_OPTIONS','NODE_PATH','PYTHONPATH','PYTHONHOME'].includes(key))),PYTHONDONTWRITEBYTECODE:'1',PYTHONNOUSERSITE:'1'}});
 need(!r.error&&!r.signal&&r.status===0&&!r.stderr,'Original BUILD kernel argv/environment unavailable');const v=JSON.parse(r.stdout);
 strictKeys(v,['owner','argv','originalArgvSha256','nativeCwd','paths','unsupportedPresence','special','executionNonceSha256','nodeOptions']);strictKeys(v.paths,CAPTURE_BUILD_PATHS);strictKeys(v.unsupportedPresence,CAPTURE_BUILD_UNSUPPORTED);strictKeys(v.special,['AGLIT_PACKAGE_BUILD_RESERVATION','AGLIT_PACKAGE_OUTPUT_OPERATION','AGLIT_PACKAGE_OUTPUT_GROUP','AGLIT_PACKAGE_CD_SOURCE_COMMIT','AGLIT_PIPELINE_SOURCE_COMMIT']);strictKeys(v.nodeOptions,['present','qualified','memoryMiB']);
 need(equal(v.owner,owner)&&v.originalArgvSha256===row.nativeArgvSha256&&v.nodeOptions.qualified===true&&Object.values(v.unsupportedPresence).every(x=>x===false)&&SHA.test(v.executionNonceSha256||''),'Unknown BUILD preload/compiler/interpreter/input override');
 controls.push({path:row.source,originalBuildNativeObservation:v});return v;
}
function captureBuildEnvironment({observed,role,root,home,allocation:a,source}){
 const scopes=[],special=observed.special;
 const p=observed.paths,publicConfig=path.join(a.outputs.workspace,'public-config');need(p.HOME===home&&special.AGLIT_PIPELINE_SOURCE_COMMIT===null&&special.AGLIT_PACKAGE_CD_SOURCE_COMMIT===source,'Unsupported BUILD operator/source binding');
 for(const key of CAPTURE_BUILD_PATHS)if(!['HOME','PATH','TMPDIR','AGLIT_HEAVY_DEPLOY_LOCK_ROOT','AGLIT_LOW_RESOURCE_LOCK_ROOT','AGLIT_RELEASE_DIR','AGLIT_DEPLOY_CONFIG_ROOT','AGLIT_DEPLOY_WORK_DIR'].includes(key))need(p[key]===null,'Unqualified inherited BUILD path selector: '+key);
 need(p.AGLIT_DEPLOY_WORK_DIR===null||p.AGLIT_DEPLOY_WORK_DIR===path.join(home,'.aglit-ai/deploy/aglit-ai'),'Unknown original BUILD workspace override');if(p.AGLIT_DEPLOY_WORK_DIR)scopes.push(p.AGLIT_DEPLOY_WORK_DIR);
 const deploy=role.kind==='local-package-deployer';need(p.AGLIT_RELEASE_DIR===(deploy?a.outputs.outputDirectory:null)&&p.AGLIT_DEPLOY_CONFIG_ROOT===(deploy?publicConfig:null),'BUILD release/config override differs from original generated paths');
 need(typeof p.AGLIT_HEAVY_DEPLOY_LOCK_ROOT==='string'&&p.AGLIT_HEAVY_DEPLOY_LOCK_ROOT.startsWith(path.join(home,'.aglit-ai/deploy/aglit-ai/.deploy-locks/build-invocations')+'/')&&UUID.test(path.basename(p.AGLIT_HEAVY_DEPLOY_LOCK_ROOT)),'Unknown BUILD heavy lock selector');scopes.push(p.AGLIT_HEAVY_DEPLOY_LOCK_ROOT);
 need(p.AGLIT_LOW_RESOURCE_LOCK_ROOT===null||typeof p.AGLIT_LOW_RESOURCE_LOCK_ROOT==='string'&&path.isAbsolute(p.AGLIT_LOW_RESOURCE_LOCK_ROOT)&&path.basename(p.AGLIT_LOW_RESOURCE_LOCK_ROOT).startsWith('aglit-work-invocation-'),'Unknown BUILD low-resource selector');if(p.AGLIT_LOW_RESOURCE_LOCK_ROOT)scopes.push(p.AGLIT_LOW_RESOURCE_LOCK_ROOT);
 need(typeof p.TMPDIR==='string'&&path.isAbsolute(p.TMPDIR),'Original BUILD temporary selector absent');scopes.push(path.normalize(p.TMPDIR));
 const bins=[path.join(root,'packages/desktop-app/node_modules/.bin'),path.join(home,'.cache/node/corepack/v1/pnpm/12.6.0/dist/node-gyp-bin'),path.join(root,'node_modules/.bin'),path.dirname(observed.argv[0]),'/opt/homebrew/bin','/usr/bin','/bin','/usr/sbin','/sbin'];need(p.PATH===bins.join(':'),'Unknown BUILD executable search path');scopes.push(...bins);
 return {scopes,publicConfig};
}
function buildOperationCapsule(home,reference){
 need(UUID.test(reference.id||''),'Original BUILD operation identity required');
 const roots=[path.join(home,'.aglit-ai/pipelines/release-artifacts'),path.join(home,'.aglit-ai/release-artifacts')],capsule=path.dirname(exactPath(reference.evidence));
 need(roots.some(root=>capsule===path.join(root,'.package-operations-desktop-app',reference.id))&&reference.evidence===path.join(capsule,'operation.json'),'Original BUILD capsule route differs');return capsule;
}
function assertBuildOutputSuffix(op,a,capsule,controls){
 need(a.outputSuffix===op.outputSuffix,'Original BUILD output suffix differs');
 if(!a.slot){need(a.outputSuffix===op.id,'Original legacy BUILD output suffix differs');return;}
 const slots=require('./package-output-slots.cjs');slots.validate(a.slot);
 need(equal(allocations.original(capsule,op.allocationSha256),a)&&a.id===op.id&&a.slot.id===op.id&&a.outputSuffix===slots.suffix(op.packageName,a.slot.index),'Original BUILD slot allocation differs');
 const claim=slots.assert(a),held=readControl(path.join(a.parent,'.'+a.packageName+'-slot-'+a.slot.index,'owner.json'),controls,{canonicalJson:true});need(held.control.sha256===claim.sha256,'Original BUILD slot claim changed');
 const pointer=readControl(path.join(a.payloadRoot,'allocation-owner.json'),controls,{canonicalJson:true});strictKeys(pointer.value,['kind','id','capsule','allocationSha256']);
 need(pointer.value.kind==='aglit-normal-package-output-owner-v1'&&pointer.value.id===op.id&&pointer.value.capsule===capsule&&pointer.value.allocationSha256===op.allocationSha256,'Original BUILD slot payload owner differs');
}
function captureBuildInputs(row,home,controls,references){
 need(process.platform==='darwin'&&row&&['build-github-package.cjs','deploy.js'].includes(row.basename)&&Number.isSafeInteger(row.pid)&&row.pid>1,'Exact native Desktop BUILD reader required');
 const root=sourceRoot(row.source),owner=lifecycle.occurrence(row.pid);need(owner.uid===process.getuid()&&owner.ppid===row.ppid&&lifecycle.sameOccurrence(owner,row.nativeOccurrence),'Original BUILD occurrence changed');nativeInvocationUnchanged(row,owner);
 const observed=captureBuildObservation(row,owner,root,controls),role=captureBuildClassify(root,observed.argv);need(observed.argv[row.nativeScriptTokenIndex]===row.source,'Original BUILD script token differs');
 const policy=require('./package-cd-capture-reader-policy.cjs'),profile=policy.buildFiles,heldPolicy=readControl(path.join(__dirname,'package-cd-capture-reader-policy.cjs'),controls,{json:false,maximum:65536});need(heldPolicy.source==="'use strict';\n// Dependency-only current-main metadata/worker input envelope.\nmodule.exports=Object.freeze("+JSON.stringify(policy)+");\n"&&object(profile)&&Object.keys(profile).length===174,'Closed reviewed BUILD source profile required');
 const self=readControl(__filename,controls,{json:false,maximum:2*1024**2});for(const [relative,digest]of Object.entries(profile)){const digests=relative==='packages/desktop-app/scripts/deploy.js'&&equal(digest,['573a94734a115fcbbff1674173d82c2b5a782fcb43425216cd5aefa82a587a74','f84edf352fd77840675b826ec29f3432b6ccf69d602422fdccb47ea7e5b8b9e6'])?digest:[digest];need(digests.every(v=>typeof v==='string'&&SHA.test(v))&&!relative.split('/').includes('..')&&!path.isAbsolute(relative),'Closed BUILD profile route required');const c=readControl(path.join(root,relative),controls,{json:false,maximum:2*1024**2});need((digests.includes(c.control.sha256)||relative==='scripts/deploy/package-output-references.cjs'&&[self.control.sha256,'d956b28c33b60a320775f560410010e72e3c72a7afcdd408a5f6b83c4c261540','f546362dcff4b330b12097f5b917058ef134787a6b253462da2dbe79cce820bc'].includes(c.control.sha256))&&sourcePredatesOccurrence(c.control,owner),'Unreviewed or post-start BUILD source');}
 const special=observed.special,reference=special.AGLIT_PACKAGE_BUILD_RESERVATION;strictKeys(reference,['evidence','id','sha256']);need(UUID.test(reference.id)&&SHA.test(reference.sha256)&&equal(reference,special.AGLIT_PACKAGE_OUTPUT_OPERATION),'Original BUILD operation references differ');
 const capsule=buildOperationCapsule(home,reference);
 const operation=readControl(reference.evidence,controls),op=operation.value;need(operation.control.sha256===reference.sha256&&op.kind==='aglit-native-package-build-operation-v1'&&op.version===1&&op.outputLifecycleVersion===1&&op.id===reference.id&&op.state==='building'&&op.sourceRoot===root&&op.packageName==='desktop-app'&&op.platform==='mac'&&op.resourceJobId===null&&UUID.test(op.outputSuffix)&&SOURCE.test(op.source)&&SHA.test(op.allocationSha256),'Original active BUILD operation differs');
 const allocation=readControl(path.join(capsule,'allocation.json'),controls),a=allocation.value;need(allocation.control.sha256===op.allocationSha256&&a.kind==='aglit-normal-package-output-allocation-v1'&&a.version===1&&a.id===op.id&&a.outputSuffix===op.outputSuffix&&a.sourceRoot===root&&a.capsule===capsule&&a.home===home&&a.packageName==='desktop-app'&&a.platform==='mac'&&equal(op.plannedOutputs,a.outputs),'Original BUILD allocation differs');
 assertBuildOutputSuffix(op,a,capsule,controls);
 need(a.configuration.file===path.join(home,'.aglit-ai/pipeline/config.json')&&a.configuration.absent===false&&a.configuration.selectedRoot===a.artifactRoot&&a.parent===path.join(a.artifactRoot,'native-packages')&&a.payloadRoot===path.join(a.parent,'github-build-'+a.outputSuffix)&&equal(a.outputs,{workspace:path.join(capsule,'build-logs'),outputDirectory:path.join(a.payloadRoot,'artifacts'),customerOutput:null,controllerOutput:null}),'Original BUILD allocation selectors differ');
 const configured=readControl(a.configuration.file,controls);need(configured.control.sha256===a.configuration.sha256&&require('./pipeline-build-workspace.cjs').artifactRoot(configured.value)===a.artifactRoot&&equal(a.device,allocations.device(a.artifactRoot))&&equal(a.artifactRootIdentity,allocations.directoryIdentity(a.artifactRoot)),'Original BUILD native device/configuration changed');
 const created=readControl(path.join(capsule,'allocated.json'),controls);need(created.value.kind==='aglit-normal-package-output-created-v1'&&created.value.id===a.id&&equal(created.value.device,a.device)&&equal(created.value.payloadIdentity,allocations.directoryIdentity(a.payloadRoot)),'Original BUILD created payload changed');
 const configPath=path.join(home,'.aglit-ai/package-cd/config.json'),config=readControl(configPath,controls),build=require('../../packages/pipeline-app/scripts/package-cd-build-current.cjs');need(projectKnownAuthority('package-cd-config',config.value,{...config.control,cdCapturedProjected:true}).complete&&config.value.stateDirectory===path.join(home,'.aglit-ai/package-cd/state'),'Original BUILD PackageCD config unavailable');
 const target=config.value.targets.find(t=>t.id==='desktop-mac');need(target&&target.package==='packages/desktop-app'&&(!target.platform||target.platform==='darwin')&&build.supported(config.value,target),'Original Desktop target differs');let journal,current,projection;
 try{journal=build.createBuildJournal(config.value.stateDirectory,true);current=build.context(config.value,target,journal);projection=journal.closedDependencyCaptures(target.id,{beforeSequence:1});need(current.target.directory===root&&current.request?.requestId===path.basename(path.dirname(root))&&current.executionSource===op.source&&projection.currentRequestId===current.request.requestId,'BUILD source is not original selected capture');}finally{journal?.close();}
 const scopes=[root,capsule,a.payloadRoot,configPath,a.configuration.file,observed.argv[0]],nonce=readControl(path.join(capsule,'native-execution/root.json'),controls),execution=nonce.value;
 need(execution.kind==='aglit-package-native-execution-v1'&&execution.operationId===op.id&&execution.reservationSha256===reference.sha256&&execution.source===op.source&&execution.state==='spawned'&&UUID.test(execution.nonce)&&hash(execution.nonce)===observed.executionNonceSha256,'Original active BUILD execution differs');
 const native=lifecycle.nativeSnapshot();const originalOwner=lifecycle.occurrence(execution.owner.pid,native),originalChild=lifecycle.occurrence(execution.child.pid,native);need(lifecycle.sameOccurrence(originalOwner,execution.owner)&&lifecycle.sameOccurrence(originalChild,execution.child)&&originalChild.ppid===originalOwner.pid,'Original BUILD owner/child occurrence changed');
 let cursor=owner,visited=new Set();while(cursor.pid!==originalChild.pid){need(!visited.has(cursor.pid)&&visited.size<64&&cursor.ppid>1,'BUILD reader is outside original native child ancestry');visited.add(cursor.pid);cursor=lifecycle.occurrence(cursor.ppid,native);}need(lifecycle.sameOccurrence(cursor,originalChild),'Original BUILD child ancestry changed');
 const groupId=special.AGLIT_PACKAGE_OUTPUT_GROUP;if(role.kind==='heavy-build-relay')need(groupId===null&&owner.pid===originalChild.pid,'Original outer BUILD relay differs');else{
  const id=role.kind==='native-group-relay'?role.groupId:groupId;need(UUID.test(id||''),'Original BUILD group absent');const directory=path.join(capsule,'native-execution/groups',id),admission=readControl(path.join(directory,'admission.json'),controls),group=readControl(path.join(directory,'group.json'),controls),g=group.value,d=admission.value;
  need(d.kind==='aglit-package-native-group-admission-v1'&&g.kind==='aglit-package-native-group-v1'&&d.operationId===op.id&&g.operationId===op.id&&d.id===id&&g.id===id&&d.executionNonce===execution.nonce&&g.executionNonce===execution.nonce&&g.admissionSha256===admission.control.sha256&&g.role===d.role,'Original BUILD group custody differs');const guardian=lifecycle.occurrence(g.guardian.pid,native);need(lifecycle.sameOccurrence(guardian,g.guardian)&&guardian.pid===guardian.pgid&&owner.pgid===guardian.pgid&&lifecycle.sameOccurrence(lifecycle.occurrence(d.parent.pid,native),d.parent),'Original BUILD group/parent changed');need(readControl(path.join(directory,'terminal.json'),controls,{optional:true})===null,'Original BUILD group already terminal');if(role.kind==='native-group-relay')need(owner.pid===guardian.pid&&g.role==='heavy','Original group relay guardian differs');
 }
 const {scopes:environmentScopes,publicConfig}=captureBuildEnvironment({observed,role,root,home,allocation:a,source:op.source});scopes.push(...environmentScopes);
 for(const directory of [root,path.join(root,'packages/desktop-app')]){const names=fs.readdirSync(directory).filter(n=>n==='.env'||n.startsWith('.env.')).sort();need(names.length===0,'BUILD source environment file appeared');controls.push({path:directory,captureBuildSourceEnvironmentNames:names});}
 files.directory(publicConfig,true);need(equal(fs.readdirSync(publicConfig).sort(),['.env.production']),'Unknown generated BUILD configuration member');const env=readControl(path.join(publicConfig,'.env.production'),controls,{json:false,maximum:4096});need(env.source==='NODE_ENV=production\nVITE_PUBLIC_API_BASE_URL=https://console.aglit.ai/api\n','Original public BUILD configuration changed');scopes.push(publicConfig,capturePublisherCompiler(root,owner,controls));
 captureDependencyGraphInputs(root,config.control,controls,references);if(projection.donorRequestId){const donor=path.join(config.value.stateDirectory,'build-attempts',target.id,projection.donorRequestId,'source');scopes.push(donor);captureDependencyGraphInputs(donor,config.control,controls,references);}
 const resolvedScopes=[];for(const selected of [...new Set(scopes)]){const raw=exactPath(selected),resolved=resolveReference(raw,controls,controls.budget?.deadline??Date.now()+3000);ref(references,{path:row.source,authorityKind:'original-native-build-input-route'},'native-build-raw-input',raw);resolvedScopes.push(resolved);if(resolved!==raw)ref(references,{path:row.source,authorityKind:'original-native-build-input-route'},'native-build-resolved-input',resolved);}
 admitFiniteScopeRoutes(resolvedScopes,controls);nativeInvocationUnchanged(row,owner);need(lifecycle.sameOccurrence(lifecycle.occurrence(owner.pid),owner),'BUILD reader ended/changed during source-input proof');const sourceContractSha256=hash(JSON.stringify(profile));controls.push({path:row.source,verifiedCaptureBuildMode:role.kind,loadedEntry:role.loadedEntry,actualOccurrence:owner,sourceContractSha256,currentRequestId:current.request.requestId,donorRequestId:projection.donorRequestId,originalOperationId:op.id,originalAllocationSha256:allocation.control.sha256,originalExecutionSha256:nonce.control.sha256,currentAndDonorPreserved:true,captureDependenciesOnly:true});return {scopes:[...new Set(resolvedScopes)],sourceContractSha256};
}
function captureBuildMode(row,home,context,component,controls,references){
 if(!captureDependencyComponent(context,component)||!['build-github-package.cjs','deploy.js'].includes(row.basename)||row.pid===undefined)return false;
 try{const result=captureBuildInputs(row,home,controls,references);return fixedScope(result.scopes,component,{path:row.source,sha256:result.sourceContractSha256,authorityKind:'verified-capture-native-build-inputs'},references);}catch(error){controls.push({path:row.source,captureBuildUnqualified:true,reason:String(error.message).slice(0,220)});return false;}
}
function inspectCaptureBuildInputs({nativeReader,home}){
 exactPath(home);need(home===fs.realpathSync(require('node:os').userInfo().homedir),'Original native BUILD device home required');const controls=[],references=[];Object.defineProperty(controls,'budget',{value:{deadline:Date.now()+30000,maximumControls:4096,maximumBytes:16*1024**2,bytes:0,captureDependency:true,byteIdentities:new Set()}});
 try{const result=captureBuildInputs(nativeReader,home,controls,references);return {kind:'aglit-capture-build-inputs-readonly-v1',complete:true,...result,controls,references,deletionAuthorized:false};}catch(error){return {kind:'aglit-capture-build-inputs-readonly-v1',complete:false,scopes:[],controls,references,reason:String(error.message).slice(0,240),deletionAuthorized:false};}
}

function snapshotCaptureDependencies({configurationPath,targetId,requestId,dependencyRelativePath}){
 exactPath(configurationPath);need(process.platform==='darwin'&&/^[a-z0-9][a-z0-9-]{0,63}$/.test(targetId||'')&&UUID.test(requestId||'')&&/^(?:node_modules|packages\/[a-z0-9-]+\/node_modules)$/.test(dependencyRelativePath||''),'Exact captured dependency request required');
 const home=fs.realpathSync(require('node:os').userInfo().homedir);need(configurationPath===path.join(home,'.aglit-ai/package-cd/config.json'),'Canonical PackageCD capture selector required');
 const admissionControls=[],config=readControl(configurationPath,admissionControls);need(projectKnownAuthority('package-cd-config',config.value,{...config.control,cdCapturedProjected:true}).complete&&config.value.stateDirectory===path.join(home,'.aglit-ai/package-cd/state'),'Original canonical capture configuration required');
 const target=config.value.targets.find(t=>t.id===targetId),freshBuild=require('../../packages/pipeline-app/scripts/package-cd-build-current.cjs');need(target&&freshBuild.supported(config.value,target),'Supported original Mac capture target required');
 let journal,projection;try{journal=freshBuild.createBuildJournal(config.value.stateDirectory,true);need(journal&&typeof journal.closedDependencyCaptures==='function','Original capture dependency journal contract unavailable');projection=journal.closedDependencyCaptures(targetId,{requestId});}finally{journal?.close();}
 need(projection&&projection.currentRequestId!==requestId&&projection.donorRequestId!==requestId,'Current or donor capture dependencies are protected');
 const original=projection.chain.find(c=>c.requestId===requestId);need(original&&!original.unstarted&&SOURCE.test(original.sourceCommit)&&SHA.test(original.eventSha256)&&SHA.test(original.sourceProofSha256),'Original closed capture source required');
 const source=path.join(config.value.stateDirectory,'build-attempts',targetId,requestId,'source'),dependency=path.join(source,dependencyRelativePath);need(original.directory===source,'Original capture namespace changed');files.directory(source);files.directory(dependency);
 for(const [file,digest]of [[original.event.failedOccurrence.archiveFile,original.event.failedOccurrence.archiveSha256],[original.event.failedOccurrence.admissionFile,original.event.failedOccurrence.admissionSha256]]){const c=readControl(file,admissionControls);need(c.control.sha256===digest,'Original closed capture archive changed');}
 admissionControls.push({path:path.join(config.value.stateDirectory,'build-current.sqlite'),captureDependencySelection:projection,currentAndDonorPreserved:true});
 const pipelinePath=path.join(home,'.aglit-ai/pipeline/config.json'),pipeline=readControl(pipelinePath,admissionControls),artifactRoot=require('./pipeline-build-workspace.cjs').artifactRoot(pipeline.value);exactPath(artifactRoot);
 const context={home,device:allocations.device(config.value.stateDirectory),artifactRoot,platform:'mac'},component={kind:'package-cd-capture-generated-dependencies',id:hash(JSON.stringify({targetId,requestId,dependencyRelativePath,eventSha256:original.eventSha256,sourceProofSha256:original.sourceProofSha256})),path:dependency};
 const request={captureDependencies:context,component,operationRoot:null,captureRequest:{configurationPath,targetId,requestId,dependencyRelativePath}};
 captureDependencyContexts.set(context,{component,admissionControls,configurationPath,pipelinePath,configurationSha256:config.control.sha256});
 return referenceSnapshot(request);
}
function assertCaptureDependenciesUnchanged(previous){const request=snapshots.get(previous);need(request?.captureRequest,'Original in-process capture dependency snapshot required');const fresh=snapshotCaptureDependencies(request.captureRequest);need(previous.complete&&fresh.complete&&previous.sha256===fresh.sha256,'Capture dependency inputs incomplete or changed; preserve graph');return fresh;}

// Capture dependency inputs have their own semantic closure. Native actors,
// aliases, sources and all other controls remain strict, including actor loss.
function captureDependencyInputControls(controls){
 return controls.map(control=>{
  if(Object.hasOwn(control,'selectedOwnerState')){
   need(observationKeys(control,['path','selectedOwnerState'])&&path.basename(control.path)==='journal.sqlite'&&path.basename(path.dirname(control.path))==='package-dispatch'&&Array.isArray(control.selectedOwnerState)&&control.selectedOwnerState.length<=6,'Closed capture capacity observation required');
   const owners=[];for(const row of control.selectedOwnerState){need(Array.isArray(row)&&row.length===2&&!owners.includes(row[0])&&observationKeys(row[1],['status'])&&['starting','running','held','interrupted'].includes(row[1].status),'Closed capture owner status required');require('../../packages/pipeline-app/scripts/package-cd-dispatcher.cjs').validatePackageOwner(row[0]);owners.push(row[0]);}
   return {path:control.path,observedPackageOwners:owners.sort()};
  }
  if(!Object.hasOwn(control,'packageCdStateInputAuthority'))return control;
  need(observationKeys(control,['path','sha256','native','packageCdStateInputAuthority'])&&SHA.test(control.sha256)&&Array.isArray(control.native)&&control.native.length===10&&control.native.every(value=>typeof value==='string'&&/^[0-9]+$/.test(value)),'Closed capture target state native audit required');
  const authority=control.packageCdStateInputAuthority;strictKeys(authority,['kind','version','target','expectedPackage','sha256']);need(authority.kind==='aglit-package-cd-state-input-authority-v1'&&authority.version===1&&SHA.test(authority.sha256),'Closed capture target input authority required');
  return {path:control.path,packageCdStateInputAuthority:authority,nativeOwnerAndDevice:[0,2,3,4,5].map(i=>control.native[i])};
 });
}

// Only a closed producer's immutable allocation configuration is historical.
// Current canonical and selected/native custom configurations remain authorities.
function pipelineConfigurationRequests(a,closedProducer,controls){
 const requests=[{kind:'pipeline-config',path:path.join(a.home,'.aglit-ai/pipeline/config.json'),optional:true}];
 if(closedProducer){controls.push({path:a.configuration.file,historicalAllocationConfiguration:true,originallyAbsent:a.configuration.absent,originalSha256:a.configuration.sha256??null});}
 else if(!a.configuration.absent)requests.push({kind:'pipeline-config-provenance',path:a.configuration.file});
 else{const absent=readControl(a.configuration.file,controls,{optional:true});need(absent===null,'Original default config changed');controls.push({path:a.configuration.file,originalConfigurationAbsent:true});}
 return requests;
}
function referenceSnapshot(request){
 const a=request.allocation||request.controllerSource||request.captureDependencies,component=request.component,operationRoot=request.operationRoot,sourceAdmission=controllerSourceContexts.get(a)||captureDependencyContexts.get(a);
 const controls=[],references=[],unknownReaders=[],queue=[],seen=new Set(),readerRoots=new Set(),inputContracts=new Map(),nativeOwners=new Map(),frozenOwners=new Map(),selectedFrozenRoots=new Set();let bytes=0,closedProducer=false;const deadline=Date.now()+30000;Object.defineProperty(controls,'budget',{value:{deadline,maximumControls:4096,maximumBytes:16*1024**2,bytes:0,captureDependency:captureDependencyContexts.has(a),byteIdentities:new Set()}});
 const enqueue=(kind,p,extra={})=>queue.push({kind,path:exactPath(p),...extra});
 const cdContexts=(v,c)=>{
  // Missing captured-source dependencies defer collection explicitly; no foreign source fallback.
  const freshBuild=require('../../packages/pipeline-app/scripts/package-cd-build-current.cjs'),capacity=require('../../packages/pipeline-app/scripts/package-cd-capacity-status.cjs'),dispatcher=require('../../packages/pipeline-app/scripts/package-cd-dispatcher.cjs');
  let journal;try{journal=freshBuild.createBuildJournal(v.stateDirectory,true);const owners=[...new Set(v.targets.map(dispatcher.canonicalPackageOwner))],ownership=capacity.readCapacityOwnership(v.stateDirectory,owners);controls.push({path:path.join(v.stateDirectory,'package-dispatch/journal.sqlite'),selectedOwnerState:[...ownership]});
   for(const target of v.targets){const current=freshBuild.context(v,target,journal),name=path.posix.basename(target.package);if(captureDependencyContexts.has(a)&&freshBuild.supported(v,target)){const projection=journal.closedDependencyCaptures(target.id,{beforeSequence:1});if(projection?.donorRequestId)ref(references,{...c,authorityKind:'package-cd-immediate-donor'},'capture-generated-input-donor',path.join(v.stateDirectory,'build-attempts',target.id,projection.donorRequestId,'source'),{target:target.id,requestId:projection.donorRequestId});}if(sourceAdmission){for(const directory of new Set([target.directory,current.target.directory]))ref(references,{...c,authorityKind:'package-cd-current-source'},'configured-or-captured-source',directory,{target:target.id});}if(['desktop-app','host-app'].includes(name))readerRoots.add(current.target.directory);if(current.target.nativeBuildInput!==undefined)enqueue('host-native-build-input',current.target.nativeBuildInput,{readerSourceRoot:current.target.directory});controls.push({path:path.join(v.stateDirectory,'build-current.sqlite'),target:target.id,selectedRecordSha256:hash(JSON.stringify(current.record??null)),selectedStateFile:current.stateFile,selectedSource:current.target.directory,executionSource:current.executionSource??null});enqueue('package-cd-target-state',current.stateFile,{optional:true,target:target.id,expectedPackage:current.target.package,selectedSourceDirectory:current.target.directory});if(['desktop-app','host-app'].includes(name))enqueue('package-build-receipt',path.join(current.target.directory,'.deploy-state',name+'-package.json'),{optional:true,packageName:name});}
  }finally{journal?.close();}
 };
 const apply=(kind,value,c,extra={},hostParser)=>{const provenance={...c,...extra};if(hostParser)selectedHostParsers.set(provenance,hostParser);const p=projectKnownAuthority(kind,value,provenance);references.push(...p.references);unknownReaders.push(...p.unknownReaders);queue.push(...p.discover);};
 try{
  if(sourceAdmission){controls.push(...sourceAdmission.admissionControls);enqueue('pipeline-config',sourceAdmission.pipelinePath);const currentConfig=readControl(sourceAdmission.configurationPath,controls);need(currentConfig.control.sha256===sourceAdmission.configurationSha256,'Original source reference configuration changed');controllerSourceControls(currentConfig.value,currentConfig.control,controls,references);}
  else{
  files.directory(operationRoot,true);files.directory(a.capsule,true);const allocation=readControl(path.join(a.capsule,'allocation.json'),controls,{canonicalJson:true});need(equal(allocation.value,a),'Original allocation bytes differ');allocations.original(a.capsule,allocation.control.sha256);
  const original=readControl(path.join(a.capsule,'original-operation.json'),controls,{canonicalJson:true});need(original.value.id===a.id&&original.value.sourceRoot===a.sourceRoot&&original.value.outputLifecycleVersion===1&&original.value.allocationSha256===allocation.control.sha256,'Original operation/allocation changed');
  const current=readControl(path.join(a.capsule,'operation.json'),controls,{canonicalJson:true});need(current.value.id===a.id&&current.value.allocationSha256===allocation.control.sha256,'Original current operation changed');
  if(current.value.sourceAdmission!==undefined){
   need(equal(current.value.sourceAdmission,original.value.sourceAdmission),'Original operation admission metadata changed');
   const reference=current.value.sourceAdmission.reference,frozen=readControl(exactPath(reference.file),controls,{maximum:65536});
   need(frozen.control.sha256===reference.sha256&&equal(frozen.value,current.value.sourceAdmission.admission),'Original operation admission record changed');
  }
  let nativeProducerClosed=false;try{const c=lifecycle.frozenContext(a.capsule,a.sourceRoot),v=readControl(path.join(c.execution,'root.json'),controls);nativeProducerClosed=v.value.state==='closed'&&v.value.nativeRecordedProcessGroupsClosedVerified===true&&v.value.nativeDescendantClosureVerified===false&&lifecycle.inspectGroups(c).closed;controls.push({path:path.join(c.execution,'groups'),selectedNativeGroupsClosed:nativeProducerClosed});}catch(error){unknown(unknownReaders,'native-package-producer',String(error.message).slice(0,200));}closedProducer=nativeProducerClosed&&['built','build-attention'].includes(current.value.state);if(nativeProducerClosed&&closedSupersededCaptureOperation(current.value,a.home,controls))supersededCaptureOperations.add(current.value);apply('normal-package-operation',current.value,current.control,{nativeProducerClosed});
  }
  // Previous/built audit receipts are provenance only; current stateFile and
  // explicit registered read scopes protect actual inputs. Never self-pin history.
  const producerConfigurations=sourceAdmission?[]:pipelineConfigurationRequests(a,closedProducer,controls);
  enqueue('package-cd-config',path.join(a.home,'.aglit-ai/package-cd/config.json'),{optional:true});
  const selected=selectedContexts(a.home,a.artifactRoot,{captureDependencies:Boolean(request.captureRequest)});const admissionReaderRoots=[...new Set([...(selected.selectedSourceScripts||[]),...selected.nativeReaderScripts].filter(r=>r.basename==='pipeline-runner.cjs').map(r=>sourceRoot(r.source)))];controls.push(...selected.controls);unknownReaders.push(...selected.unknownReaders);for(const c of selected.configs)enqueue(c.kind,c.path);
  // Explicit native/registered selections precede optional canonical discovery.
  for(const q of producerConfigurations)enqueue(q.kind,q.path,{optional:q.optional===true});
  // Only actual selected/native sources are reader authority; allocation.sourceRoot
  // remains immutable terminal provenance and is not a permanent live reader.
  configuredCodeRoots(selected.selectedSourceScripts||[],a.artifactRoot,selectedFrozenRoots);
  const processSnapshot=selected.nativeReaderScripts.length||(selected.nativeFrozenScripts||[]).length?lifecycle.nativeSnapshot():null;for(const source of selected.nativeFrozenScripts||[]){selectedFrozenRoots.add(source.directory);try{const owner=lifecycle.occurrence(source.pid,processSnapshot);need(owner.ppid===source.ppid&&lifecycle.sameOccurrence(owner,source.nativeOccurrence),'Selected frozen native occurrence changed');const c=readControl(source.source,controls,{json:false,maximum:2*1024**2});need(sourcePredatesOccurrence(c.control,owner),'Frozen entrypoint changed after native reader start');const list=frozenOwners.get(source.directory)||[];list.push(owner);frozenOwners.set(source.directory,list);controls.push({path:source.source,selectedNativeOccurrence:owner});}catch(error){unknown(unknownReaders,'selected-frozen-native-source',String(error.message).slice(0,200),{path:source.source,sha256:'0'.repeat(64)});}}for(const source of selected.nativeReaderScripts){try{const owner=lifecycle.occurrence(source.pid,processSnapshot);need(owner.ppid===source.ppid&&lifecycle.sameOccurrence(owner,source.nativeOccurrence),'Selected native reader occurrence changed');const root=sourceRoot(source.source),entry=readControl(source.source,controls,{maximum:2*1024**2,json:false});need(sourcePredatesOccurrence(entry.control,owner),'Actual entrypoint changed after native reader start');if(request.captureRequest)captureReaderEnvironment(owner,controls,{publisher:source.basename==='github-package-release.cjs',executableOnly:['build-github-package.cjs','deploy.js'].includes(source.basename)});const list=nativeOwners.get(root)||[];list.push(owner);nativeOwners.set(root,list);controls.push({path:source.source,selectedNativeOccurrence:owner});}catch(error){const inventory=source.basename==='pipeline-runner.cjs'?lifecycle.nativeSnapshot():null;if(inventory&&!inventory.rows.some(p=>p.pid===source.pid)){controls.push({path:source.source,naturallyExitedObservedRunner:source.nativeOccurrence,descendantClosureInferred:false});}else unknown(unknownReaders,'source-loaded-provenance',String(error.message).slice(0,200),{path:source.source,sha256:'0'.repeat(64)});}}
  const selectedRoleRows=(selected.selectedSourceScripts||[]).filter(row=>!selected.nativeReaderScripts.some(native=>native.source===row.source&&equal(native.invocationRole,row.invocationRole)&&native.configPath===row.configPath));const roleResults=new Map();for(const row of [...selectedRoleRows,...selected.nativeReaderScripts]){const key=JSON.stringify({source:row.source,role:row.invocationRole,configPath:row.configPath,pid:row.pid??null}),root=sourceRoot(row.source);if(!roleResults.has(key))roleResults.set(key,nonPayloadRole(row,a.home,component,controls,references,nativeOwners.get(root)||[],a)||row.invocationRole?.kind==='pipeline-runner'&&finiteReaderRole(row,a.home,component,a,controls,references,nativeOwners.get(root)||[]));if(!roleResults.get(key))readerRoots.add(root);}
  if(sourceAdmission)for(const row of [...(selected.selectedSourceScripts||[]),...selected.nativeReaderScripts,...(selected.nativeFrozenScripts||[])])ref(references,{path:row.selectedBy||row.source,sha256:hash(JSON.stringify(row)),authorityKind:'current-executable-source'},row.pid===undefined?'configured-future-executable':'actual-native-executable',row.source,{...(row.pid===undefined?{}:{pid:row.pid})});
  const nativeInputInventory=uses.adoptedConsumers({includeNativeInputReaders:true});const adoption=uses.adoptedConsumers();const expectedConsumers=['github-publication-input','github-existing-publication-input','r2-customer-input','public-cohort-zip-input','pipeline-controller-archive-input','pipeline-controller-app-input','pipeline-customer-download-input'];need(Array.isArray(adoption)&&equal(adoption.map(v=>v.consumer).sort(),expectedConsumers.slice().sort()),'Closed original seven-reader inventory required');need(Array.isArray(nativeInputInventory)&&equal(nativeInputInventory.map(v=>v.consumer).sort(),[...expectedConsumers,'pipeline-host-native-input','pipeline-host-admission-publication-input','host-cd-native-input'].sort()),'Closed native-input reader inventory required');
  for(const row of adoption){need(object(row)&&typeof row.consumer==='string'&&SHA.test(row.sourceSha256),'Unknown adopted reader inventory');controls.push({path:row.file,sha256:row.sourceSha256,consumer:row.consumer,adopted:row.adopted===true});if(row.adopted!==true)unknown(unknownReaders,row.consumer,'Selected consumer entrypoint is unadopted');}
  for(const source of selected.nativeReaderScripts){const expected=adoption.find(x=>path.basename(x.file)===source.basename);if(!expected)continue;try{const c=readControl(source.source,controls,{maximum:2*1024**2,json:false});if(!expected||expected.adopted!==true||c.control.sha256!==expected.sourceSha256)unknown(unknownReaders,'current-unadopted-reader-source','Actual current reader source has no reviewed compatible registration',{path:source.source,sha256:c.control.sha256});}catch(error){unknown(unknownReaders,'current-unadopted-reader-source',String(error.message).slice(0,200),{path:source.source,sha256:'0'.repeat(64)});}}
  const readers=sourceAdmission?{complete:true,uses:[],controls:[],unknownReaders:[]}:uses.inspectUses(a.capsule);need(readers&&typeof readers.complete==='boolean'&&Array.isArray(readers.uses)&&Array.isArray(readers.controls)&&Array.isArray(readers.unknownReaders),'Original reader-use inspection unavailable');controls.push(...readers.controls);unknownReaders.push(...readers.unknownReaders);if(!readers.complete&&!readers.unknownReaders.length)unknown(unknownReaders,'registered-reader-inspection','Original reader-use inspection is incomplete');
  for(const u of readers.uses)if(!u.closed)for(const p of u.inputPaths)ref(references,{authorityKind:'registered-reader-use',path:path.join(a.capsule,'reader-uses',u.id,'use.json'),sha256:readers.controls.find(c=>c.path===path.join(a.capsule,'reader-uses',u.id,'use.json'))?.sha256||readers.sha256},'active-reader-input',p,{consumer:u.consumer,owner:u.owner});
  while(queue.length){need(Date.now()<deadline&&seen.size<128,'Bounded selected-authority inventory exceeded');const q=queue.shift(),key=JSON.stringify([q.path,q.kind,q.inputName??null,q.expectedSha256??null,q.readerSourceRoot??null]);if(seen.has(key))continue;seen.add(key);try{if(q.kind==='pinned-host-native-input'){expandPinnedNativeInput(q,controls,references,inputContracts,{artifactRoot:a.artifactRoot,component});continue;}const v=readControl(q.path,controls,{optional:q.optional===true});if(!v)continue;bytes+=fs.statSync(q.path).size;need(bytes<=8*1024**2,'Selected-authority byte budget exceeded');
   if(q.kind==='host-native-build-input'){if(!nativeInputReaderCoverage(q.readerSourceRoot,'host-cd-native-input',nativeInputInventory,controls,nativeOwners.get(q.readerSourceRoot)||[]))unknown(unknownReaders,'unregistered-host-native-base-reader','PackageCD native input admission lacks a verified first-byte registration source/native occurrence before descriptor/base reads and through reference publication',v.control);for(const relative of ['packages/host-app/scripts/cd-native-inputs.cjs','packages/host-app/scripts/cd-native-inputs.schema.json','packages/host-app/scripts/cd-native-inputs-v2.schema.json'])inputSourceContract(relative,controls,inputContracts,{readerSourceRoot:q.readerSourceRoot});const parser=selectedHostParser(q.readerSourceRoot,controls,inputContracts);apply(q.kind,v.value,v.control,q,parser);}else if(q.kind==='package-cd-config'){const p=projectKnownAuthority(q.kind,v.value,{...v.control,...q,cdCapturedProjected:true});references.push(...p.references);unknownReaders.push(...p.unknownReaders);queue.push(...p.discover);cdContexts(v.value,v.control);}else if(q.kind==='pipeline-config-provenance')apply('pipeline-config',v.value,v.control,{...q,configuredJobsProjected:true});else if(q.kind==='pipeline-config'){apply(q.kind,v.value,v.control,{...q,configuredJobsProjected:true});if([...(v.value.hostControllerProducers||[]),...(v.value.hostControllerProducerRecipes||[])].some(p=>p.platform==='mac'&&Object.keys(p.inputs||{}).length))unknown(unknownReaders,'unregistered-host-native-base-reader','Configured Host producer inputs lack original output read admission before base reads and through reference publication',v.control);storedHostAdmissions(v.value,v.control,controls,references,unknownReaders,queue,inputContracts,admissionReaderRoots);pipelineJobs(v.value,v.control,controls,references,unknownReaders,readerRoots,{home:a.home,device:a.device,allocation:a,component,selectedReaders:selected});}else{apply(q.kind,v.value,v.control,q);if(q.kind==='package-cd-target-state')targetStateInputAuthority(v.value,v.control,q);}
   }catch(error){unknown(unknownReaders,'selected-authority-inspection',q.kind+': '+String(error.message).slice(0,250),{path:q.path,sha256:'0'.repeat(64)});}
  }
  for(const root of [...readerRoots].sort()){const rows=[...(selected.selectedSourceScripts||[]),...selected.nativeReaderScripts].filter(r=>sourceRoot(r.source)===root);if(rows.length&&rows.every(row=>nonPayloadRole(row,a.home,component,controls,references,nativeOwners.get(root)||[],a)||finiteReaderRole(row,a.home,component,a,controls,references,nativeOwners.get(root)||[])||finiteProxyRole(row,a.home,component,a,controls,references,nativeOwners.get(root)||[])||packageCdFiniteDelegation(row,a.home,a,component,controls,references,adoption,nativeOwners.get(root)||[])||captureDependencyFiniteDelegation(row,a.home,a,component,controls,references,adoption,nativeOwners.get(root)||[])||captureCurrentPackageMode(row,a.home,a,component,controls,references,nativeOwners.get(root)||[])||capturePublisherMode(row,a.home,a,component,controls,references,nativeOwners.get(root)||[])||captureBuildMode(row,a.home,a,component,controls,references)))continue;if(sourceAdmission&&(rows.length||(nativeOwners.get(root)||[]).length))unknown(unknownReaders,'controller-source-reader-contract','Generic selected/native asset reader has no reviewed source-input envelope; normal output-use admission alone is insufficient',{path:root,sha256:'0'.repeat(64)});inspectSourceReaders(root,[...adoption,...[...inputContracts.values()].filter(c=>c.readerSourceRoots.includes(root))],controls,unknownReaders,nativeOwners.get(root)||[],a.platform);}
  for(const profile of ['Aglit AI','Aglit AI (Dev)','Aglit AI (Dev Runtime)']){
   const root=path.join(a.home,'Library/Application Support',profile);files.canonical(root);if(!fs.existsSync(root)){controls.push({path:root,absentDirectory:true});continue;}
   const legacy=readControl(path.join(root,'deploy.json'),controls,{optional:true});let stored=null;try{stored=runtimeStoredKey(root,controls);}catch(error){unknown(unknownReaders,'runtime-namespace-migration',String(error.message).slice(0,300));}
   const fallback=readControl(path.join(root,'deploy/runtime-generations.json'),controls,{optional:true});
   // Match supervisor loadState once SQLite's deploy namespace is authoritative:
   // durable plaintext wins only with a higher valid revision. No SQL mutation/import.
   const current=selectDurableRuntimeState(stored,fallback?.value||null);
   if(current){const selectedPath=stored&&current===stored?path.join(root,'storage-v2.sqlite'):path.join(root,'deploy/runtime-generations.json'),digest=runtimeInputDigest(current);controls.push({path:root,selectedRuntimeAuthority:{controlPath:selectedPath,inputAuthoritySha256:digest,storedPresent:stored!==null,fallbackPresent:Boolean(fallback)}});apply('runtime-generations',current,{path:selectedPath,sha256:digest});}
   const alternate=legacy?.value['runtime-generations'];if(alternate!==undefined&&alternate!==null){need(object(alternate),'Unknown legacy deploy key');apply('runtime-generations',alternate,{path:path.join(root,'deploy.json'),sha256:legacy.control.sha256});const alternateWinner=selectDurableRuntimeState(alternate,fallback?.value||null);if(alternateWinner&&alternateWinner!==alternate&&alternateWinner!==current)apply('runtime-generations',alternateWinner,fallback.control);controls.push({path:path.join(root,'deploy.json'),possibleBackendUnion:true});}
  }
  frozenInputs(a.artifactRoot,controls,references,unknownReaders,component,selectedFrozenRoots,frozenOwners);
  need(Date.now()<deadline,'Reference inspection deadline reached');
 }catch(error){unknown(unknownReaders,'original-reference-inspection',String(error.message).slice(0,300));}
 const matches=[];try{need(references.length<=4096,'Reference row bound reached');const aliases=new Map();for(const r of references){if(overlaps(r.exactPath,component.path)){matches.push(r);continue;}if(!aliases.has(r.exactPath))aliases.set(r.exactPath,resolveReference(r.exactPath,controls,deadline));if(overlaps(aliases.get(r.exactPath),component.path))matches.push({...r,nativeResolvedPath:aliases.get(r.exactPath)});}}catch(error){unknown(unknownReaders,'native-reference-alias-inspection',String(error.message).slice(0,300));}
 references.sort((x,y)=>JSON.stringify(x).localeCompare(JSON.stringify(y)));controls.sort((x,y)=>JSON.stringify(x).localeCompare(JSON.stringify(y)));unknownReaders.sort((x,y)=>JSON.stringify(x).localeCompare(JSON.stringify(y)));
 const result={version:1,...(sourceAdmission?{kind:request.captureRequest?'aglit-capture-dependency-reference-snapshot-v1':'aglit-controller-source-reference-snapshot-v1',purpose:request.captureRequest?'capture-generated-dependencies':'controller-source',lockReleaseAuthorized:false,referenceCoverage:['configured-source','controller-current-active-prepare','cd-current-captured-queued','pipeline-complete-queue-and-bases','configured-and-reusable-host-inputs','runtime-and-sessions','current-frozen-readers','native-selected-and-relay-future']}:{}),component:sourceAdmission?component:{id:component.id,path:component.path},complete:unknownReaders.length===0,references,matches,unknownReaders,controls,sha256:hash(JSON.stringify({component:request.component,controls:request.captureRequest?captureDependencyInputControls(controls):sourceAdmission?controls:inputFingerprintControls(controls),references,unknownReaders})),nativeClosureVerified:false,observedAt:new Date().toISOString()};snapshots.set(result,request);return result;
}
function resolveReference(p,controls,deadline){
 exactPath(p);const identities=[],seen=new Set();let segments=0;
 function walk(value,depth){
  exactPath(value);need(depth<=16&&!seen.has(value),'Native reference alias cycle or depth limit');seen.add(value);const parts=value.split(path.sep).filter(Boolean);need(parts.length<=128,'Reference path depth bound reached');let prefix=path.parse(value).root,resolved=prefix;
  for(let index=0;index<parts.length;index++){
   need(Date.now()<deadline&&++segments<=1024,'Native reference resolution bound reached');prefix=path.join(prefix,parts[index]);let before;
   try{before=fs.lstatSync(prefix,{bigint:true});}catch(error){need(error.code==='ENOENT','Native reference prefix unavailable');return path.join(resolved,...parts.slice(index));}
   need(before.isDirectory()||before.isFile()||before.isSymbolicLink(),'Unknown native reference entry');const link=before.isSymbolicLink()?fs.readlinkSync(prefix):null;const stable=s=>['dev','ino','mode','uid','gid','birthtimeNs',...(link!==null?['size','mtimeNs','ctimeNs']:[])].map(k=>String(s[k]));
   if(link!==null){identities.push({path:prefix,native:stable(before),link});const target=walk(path.join(path.resolve(path.dirname(prefix),link),...parts.slice(index+1)),depth+1);need(equal(stable(before),stable(fs.lstatSync(prefix,{bigint:true})))&&fs.readlinkSync(prefix)===link,'Native reference alias changed');return target;}
   resolved=fs.realpathSync.native(prefix);need(equal(stable(before),stable(fs.lstatSync(prefix,{bigint:true}))),'Native reference prefix changed');identities.push({path:prefix,native:stable(before)});
  }
  return resolved;
 }
 const resolved=walk(p,0);controls.push({path:p,nativeReferenceResolution:resolved,existingPrefixIdentities:identities});return resolved;
}
function assertControllerSourceUnchanged(previous){const request=snapshots.get(previous);need(request?.sourceRequest,'Original in-process source reference snapshot required');const fresh=snapshotControllerSource(request.sourceRequest);need(previous.complete&&fresh.complete&&previous.sha256===fresh.sha256,'Source references incomplete or changed; preserve original controller');return fresh;}
// Bounded nonsecret evidence of a real refusal; this never changes authority.
function referenceTransitionSummary(previous,fresh){
 const delta=(before,after,samples)=>{
  const counts=new Map();for(const row of after){const key=JSON.stringify(row);counts.set(key,(counts.get(key)||0)+1);}
  const removed=[];for(const row of before){const key=JSON.stringify(row),count=counts.get(key)||0;if(count)counts.set(key,count-1);else removed.push(row);}
  const added=[];for(const row of after){const key=JSON.stringify(row),count=counts.get(key)||0;if(count){added.push(row);counts.set(key,count-1);}}
  const sample=row=>({pathSha256:hash(typeof row.path==='string'?row.path:typeof row.exactPath==='string'?row.exactPath:''),shape:Object.keys(row).filter(k=>k!=='path'&&k!=='exactPath'&&/^[A-Za-z][A-Za-z0-9]{0,47}$/.test(k)).sort().slice(0,6),rowSha256:hash(JSON.stringify(row))});
  return {removedCount:removed.length,addedCount:added.length,removedSha256:hash(JSON.stringify(removed)),addedSha256:hash(JSON.stringify(added)),removedSamples:removed.slice(0,samples).map(sample),addedSamples:added.slice(0,samples).map(sample)};
 };
 const families=rows=>{const counts=new Map();for(const row of rows){const f=typeof row.family==='string'&&/^[a-z][a-z0-9-]{0,95}$/.test(row.family)?row.family:'unknown';counts.set(f,(counts.get(f)||0)+1);}return [...counts].sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0).slice(0,8).map(([family,count])=>({family,count}));};
 const result={kind:'aglit-package-reference-transition-refusal-v1',version:1,previousSha256:previous.sha256,freshSha256:fresh.sha256,complete:[previous.complete,fresh.complete],matchedReferenceCounts:[previous.matches.length,fresh.matches.length],unknownReaderCounts:[previous.unknownReaders.length,fresh.unknownReaders.length],unknownFamiliesBefore:families(previous.unknownReaders),unknownFamiliesAfter:families(fresh.unknownReaders),controls:delta(inputFingerprintControls(previous.controls),inputFingerprintControls(fresh.controls),2),references:delta(previous.references,fresh.references,1)};
 while(Buffer.byteLength(JSON.stringify(result))>4096){const target=[result.controls.removedSamples,result.controls.addedSamples,result.references.removedSamples,result.references.addedSamples,result.unknownFamiliesBefore,result.unknownFamiliesAfter].find(rows=>rows.length);need(target,'Bounded reference transition diagnostic required');target.pop();}
 return result;
}
function assertUnchanged(previous){const request=snapshots.get(previous);need(request,'Original in-process reference snapshot required');if(request.sourceRequest)return assertControllerSourceUnchanged(previous);if(request.captureRequest)return assertCaptureDependenciesUnchanged(previous);const fresh=snapshot(request);try{need(previous.complete&&fresh.complete,'Package references incomplete or changed; preserve original component');if(previous.sha256!==fresh.sha256)fresh.nativeObservationLoss=disappearedNativeObservations(previous,fresh);return fresh;}catch(error){try{error.referenceTransition=referenceTransitionSummary(previous,fresh);}catch{/* Diagnostic failure never relaxes the original refusal. */}throw error;}}
function inspectSelectedContexts({home,artifactRoot}){exactPath(home);exactPath(artifactRoot);return selectedContexts(home,artifactRoot);}
module.exports={inspectCaptureBuildInputs,inspectCapturePublisherInputs,snapshot,snapshotCaptureDependencies,assertCaptureDependenciesUnchanged,snapshotControllerSource,assertControllerSourceUnchanged,assertUnchanged,projectKnownAuthority,selectDurableRuntimeState,sourcePredatesOccurrence,overlaps,inspectSelectedContexts};
