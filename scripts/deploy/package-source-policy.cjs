'use strict';
// A committed policy changes relevance supersession only. It grants no build,
// GitHub, publication, device or native-process authority.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const files=require('./package-receipt-files.cjs');
const {need,hash}=files;
const schema=require('./package-source-admission.schema.json');
const MODE='finish-admitted',ENV='AGLIT_PACKAGE_CD_SOURCE_ADMISSION';
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b),bytes=value=>Buffer.from(JSON.stringify(value)+'\n');
const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value);
const instant=value=>typeof value==='string'&&Number.isFinite(Date.parse(value));
const nativePlatform=()=>process.platform==='darwin'?'mac':process.platform==='win32'?'win':null;
// Presence only: the configured descriptor still needs its ordinary native admission.
function buildInputConfigured(target){return nativePlatform()!=='mac'||target.platform&&target.platform!=='darwin'||target.package!=='packages/host-app'||target.nativeBuildInput!==undefined;}
function selected(target){return nativePlatform()!==null&&(target.platform||process.platform)===process.platform&&['packages/desktop-app','packages/host-app'].includes(target.package)&&target.pipelinePlan?.sourcePolicy===MODE;}
function parse(value){
 const keys=[...schema.required];
 need(value&&Object.keys(value).sort().join(',')===keys.sort().join(',')&&value.kind==='aglit-native-source-admission-v1'&&value.policy===MODE&&['mac','win'].includes(value.platform)&&['desktop-app','host-app'].includes(value.package)&&uuid(value.id)&&uuid(value.runId)&&uuid(value.buildAttemptId)&&/^[a-f0-9]{40}$/.test(value.source)&&/^[a-f0-9]{64}$/.test(value.configSha256)&&/^[a-f0-9]{64}$/.test(value.sourcePolicySha256)&&instant(value.admittedAt)&&typeof value.signature==='string'&&value.signature.length<=32768&&/^[a-z0-9][a-z0-9-]{0,63}$/.test(value.targetId),'Invalid frozen native source admission');
 for(const name of ['sourceRoot','stateFile'])files.canonical(value[name]);
 need(value.configFile==='packages/'+value.package+'/.aglit/pipelines.yaml'&&value.sourcePolicyFile==='packages/'+value.package+'/.aglit/'+(value.platform==='mac'?'mac':'windows')+'-publication-source-policy.json','Original committed package policy required');return value;
}
function originalState(admission,{building=false}={}){
 const original=files.read(admission.stateFile);need(original,'Original admitted run unavailable');const state=JSON.parse(original.bytes);
 need(state.sha===admission.source&&state.signature===admission.signature&&state.id===admission.targetId&&state.package==='packages/'+admission.package&&state.execution?.run?.id===admission.runId&&state.execution.run.sourceCommit===admission.source,'Original admitted run differs');
 const attempt=state.execution.attempts.find(row=>row.id===admission.buildAttemptId);
 need(attempt&&attempt.runId===admission.runId&&attempt.stepId==='build'&&instant(attempt.startedAt)&&Date.parse(attempt.startedAt)<=Date.parse(admission.admittedAt),'Original native build attempt required');
 need(building?attempt.status==='running':attempt.status==='succeeded'&&attempt.exitCode===0&&instant(attempt.completedAt),'Original native build command not verified');
 return state;
}
function committed(admission){
 const {packageConfig,macPublicationPolicy,windowsPublicationPolicy}=require('../../packages/pipeline-app/scripts/package-pipeline-config.cjs');
 const plan=packageConfig(admission.sourceRoot,'packages/'+admission.package,admission.source,[admission.sourceRoot]);
 const policy=(admission.platform==='mac'?macPublicationPolicy:windowsPublicationPolicy)(admission.sourceRoot,'packages/'+admission.package,admission.source);
 need(plan&&policy?.policy===MODE&&policy.file===admission.sourcePolicyFile&&policy.sha256===admission.sourcePolicySha256&&plan.file===admission.configFile&&plan.sha256===admission.configSha256,'Frozen source does not opt in to admitted publication');
}
function reference(file){const original=files.read(file);need(original,'Original source admission unavailable');return{file,sha256:original.sha256};}
function read(reference_,{building=true}={}){
 need(reference_&&Object.keys(reference_).sort().join(',')==='file,sha256'&&/^[a-f0-9]{64}$/.test(reference_.sha256),'Exact native admission reference required');
 const original=files.read(reference_.file);need(original?.sha256===reference_.sha256,'Native source admission changed');const admission=parse(JSON.parse(original.bytes));
 need(reference_.file===path.join(path.dirname(admission.stateFile),'source-admissions',admission.id+'.json'),'Original private admission location required');
 const state=originalState(admission,{building});need(same(state.sourceAdmission,reference_),'Current build did not admit this source');committed(admission);return admission;
}
// Called after the recorder began the actual build attempt and after the last
// gate/capacity/source checks, immediately before spawning its native command.
function admit({state,target,stateFile}){
 need(selected(target)&&state.sourcePolicyEligible===true,'Only a new opted-in build can admit a source');
 const attempt=state.execution?.attempts.at(-1);need(attempt?.stepId==='build'&&attempt.status==='running'&&uuid(attempt.id),'Native build command admission required');
 const admission=parse({kind:'aglit-native-source-admission-v1',id:crypto.randomUUID(),policy:MODE,package:target.package.slice('packages/'.length),platform:nativePlatform(),source:state.sha,sourceRoot:target.directory,stateFile,targetId:target.id,runId:state.execution.run.id,buildAttemptId:attempt.id,signature:state.signature,configFile:target.pipelinePlan.file,configSha256:target.pipelinePlan.sha256,sourcePolicyFile:target.pipelinePlan.sourcePolicyFile,sourcePolicySha256:target.pipelinePlan.sourcePolicySha256,admittedAt:new Date().toISOString()});
 committed(admission);const directory=path.join(path.dirname(stateFile),'source-admissions');
 if(process.platform==='win32'){if(!fs.existsSync(directory))files.exclusiveDirectory(directory);}else try{fs.mkdirSync(directory,{mode:0o700});}catch(error){if(error.code!=='EEXIST')throw error;}files.directory(directory,true);
 const file=path.join(directory,admission.id+'.json');files.exclusive(file,bytes(admission));return reference(file);
}
function buildAdmission(sourceRoot,packageName,platform){
 if(process.env[ENV]===undefined)return null;
 need(nativePlatform()!==null&&platform===nativePlatform(),'Matching native source admission required');
 let ref;try{ref=JSON.parse(process.env[ENV]);}catch{throw Error('Invalid native source admission environment');}
 const admission=read(ref);need(admission.sourceRoot===sourceRoot&&admission.package===packageName&&admission.source===process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT,'Original native package source differs');
 return {reference:ref,admission};
}
function environmentSuffix(packageName,environment){
 if(environment===undefined)return '';
 need(packageName==='desktop-app','Scoped source admission requires Desktop');
 const identity=require('../../packages/desktop-app/shared/desktop-environment.cjs').validate(environment);
 return '-'+identity.environment;
}
function selector(sourceRoot,packageName,environment){return path.join(sourceRoot,'.deploy-state',packageName+environmentSuffix(packageName,environment)+'-source-admission.json');}
function selectedReceipt(sourceRoot,packageName,environment){return path.join(sourceRoot,'.deploy-state',packageName+environmentSuffix(packageName,environment)+'-package.json');}
function selectBuild({sourceRoot,packageName,capsule,record,builtBytes}){
 if(!record.sourceAdmission)return;
 const built=JSON.parse(builtBytes);environmentSuffix(packageName,built.aglitDesktopEnvironment);need(same(record.aglitDesktopEnvironment,built.aglitDesktopEnvironment),'Original build environment changed');
 const {reference:ref,admission}=record.sourceAdmission;need(same(read(ref),admission),'Original build admission changed');
 const operation=files.read(path.join(capsule,'operation.json'));need(operation,'Completed native build required');const completed=JSON.parse(operation.bytes);
 need(completed.state==='built'&&same(completed.aglitDesktopEnvironment,built.aglitDesktopEnvironment),'Completed native build environment required');
 const value={kind:'aglit-native-built-source-admission-v1',operation:path.join(capsule,'operation.json'),operationSha256:operation.sha256,builtReceiptSha256:hash(builtBytes)};
 const file=selector(sourceRoot,packageName,built.aglitDesktopEnvironment);files.replace(file,bytes(value),files.read(file));
}
function publication(sourceRoot,packageName,platform,source,receipt,ref){
 if(platform!==nativePlatform())return null;
 const environment=receipt.aglitDesktopEnvironment;environmentSuffix(packageName,environment);
 if(ref!==undefined){
  need(ref&&Object.keys(ref).sort().join(',')==='file,sha256'&&typeof ref.file==='string'&&path.isAbsolute(ref.file)&&/^[a-f0-9]{64}$/.test(ref.sha256),'Exact selected build admission reference required');
  // Reviewed publication tooling may consume an older completed native build.
  // Its original selector, operation, source and run remain authoritative.
  sourceRoot=path.dirname(path.dirname(ref.file));
  need(ref.file===selector(sourceRoot,packageName,environment),'Exact selected build admission reference required');
  files.directory(sourceRoot);
 }
 const file=ref?.file??selector(sourceRoot,packageName,environment),selection=files.read(file);if(!selection){need(ref===undefined,'Frozen publication source proof unavailable');return null;}
 if(ref)need(selection.sha256===ref.sha256,'Frozen publication source proof changed');
 const binding=JSON.parse(selection.bytes);
 need(binding&&Object.keys(binding).sort().join(',')==='builtReceiptSha256,kind,operation,operationSha256'&&binding.kind==='aglit-native-built-source-admission-v1','Invalid built source admission');
 const selectedReceiptFile=selectedReceipt(sourceRoot,packageName,environment),selectedReceiptHeld=files.read(selectedReceiptFile);
 if(selectedReceiptHeld?.sha256!==binding.builtReceiptSha256){need(ref===undefined,'Selected admitted build receipt changed');return null;}
 const op=files.read(binding.operation);need(op?.sha256===binding.operationSha256,'Original admitted build changed');const record=JSON.parse(op.bytes),capsule=path.dirname(binding.operation);
 need(same(record.aglitDesktopEnvironment,environment),'Original admitted build environment differs');
 need(binding.operation===path.join(os.homedir(),'.aglit-ai/pipelines/release-artifacts','.package-operations-'+packageName,record.id,'operation.json')&&uuid(record.id),'Original private native build capsule required');
 // An old selector never qualifies another selected receipt or source.
 if(record.source!==source||record.packageName!==packageName||record.platform!==platform||record.sourceRoot!==sourceRoot)return null;
 const built=files.read(path.join(capsule,'built-package-receipt.json'));need(built?.sha256===binding.builtReceiptSha256&&record.builtReceiptSha256===binding.builtReceiptSha256&&record.state==='built'&&record.selectedReceiptPublished===true&&instant(record.finishedAt),'Original completed selected native build required');
 const b=JSON.parse(built.bytes);need(b.source===source&&b.version===receipt.version&&same(b.aglitDesktopEnvironment,environment)&&same(b.assets,receipt.assets.map(({name,size,sha256})=>({name,size,sha256}))),'Original native build receipt differs');
 const original=files.read(path.join(capsule,'original-operation.json'));need(original,'Original native build admission unavailable');const before=JSON.parse(original.bytes);
 const {reference:admissionRef,admission}=record.sourceAdmission??{};parse(admission);
 need(same(before.sourceAdmission,record.sourceAdmission)&&same(before.aglitDesktopEnvironment,environment)&&before.state==='building'&&Date.parse(admission.admittedAt)<=Date.parse(before.createdAt),'No retrospective native source qualification');
 need(same(read(admissionRef,{building:false}),admission),'Original immutable native admission changed');const frozen=files.read(admissionRef.file);
 need(admission.sourceRoot===sourceRoot&&admission.package===packageName&&admission.source===source,'Original admitted source differs');committed(admission);
 const assertUnchanged=()=>{files.unchanged(selectedReceiptFile,selectedReceiptHeld);files.unchanged(file,selection);files.unchanged(binding.operation,op);files.unchanged(path.join(capsule,'original-operation.json'),original);files.unchanged(path.join(capsule,'built-package-receipt.json'),built);files.unchanged(admissionRef.file,frozen);const state=originalState(admission);need(same(state.sourceAdmission,admissionRef),'Original run admission changed');};
 assertUnchanged();return {reference:{file,sha256:selection.sha256},admission,assertUnchanged};
}
function controllerAdmission(state,target){
 if(!selected(target)||!state.sourceAdmission)return false;
 const admission=read(state.sourceAdmission,{building:false});
 need(admission.source===state.sha&&admission.runId===state.execution?.run?.id&&admission.signature===state.signature&&admission.targetId===target.id&&admission.sourceRoot===target.directory,'Frozen run source admission differs');originalState(admission);committed(admission);return true;
}
// This is eligibility only; the controller still requires fresh disabled gate,
// exact signature/admission and native historical closure while holding its lane.
function pausedCanary(state,target,assertCompletedRecovery){
 if(process.platform!=='darwin'||!['packages/desktop-app','packages/host-app'].includes(target.package)||(target.platform||process.platform)!=='darwin'||state.phase!=='paused'||state.stage!=='verify-canary'||state.nativeClosureUnconfirmed===true||!same(state.completedStages,['canary']))return null;
 try{require('../../packages/pipeline-app/src/package-cd-report.cjs').parsePipelineExecution(state.execution);}catch{return null;}
 const execution=state.execution,attempts=execution.attempts;
 if(execution.attemptsTruncated||execution.run.status!=='paused'||execution.run.sourceCommit!==state.sha||!attempts.length||attempts.some(row=>row.runId!==execution.run.id||!['build','canary'].includes(row.stepId)||!['succeeded','blocked'].includes(row.status)||!Number.isInteger(row.exitCode)||row.signal!==null||!instant(row.startedAt)||!instant(row.completedAt)||Date.parse(row.completedAt)<Date.parse(row.startedAt)))return null;
 const last=attempts.at(-1);
 if(last.stepId!=='canary'||last.status!=='succeeded'||last.exitCode!==0)return null;
 if(state.recovery!==undefined){if(typeof assertCompletedRecovery!=='function')return null;assertCompletedRecovery(state);}
 return last;
}
function observeSuccessor(state,target,newest,relevant){
 const qualified=controllerAdmission(state,target);
 if(qualified){if(relevant)state.queuedSource=newest;else delete state.queuedSource;}
 return qualified;
}
module.exports={pausedCanary,buildInputConfigured,observeSuccessor,MODE,ENV,selected,admit,buildAdmission,selectBuild,publication,controllerAdmission,parseAdmission:parse};
