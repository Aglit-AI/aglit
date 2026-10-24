'use strict';
const fs=require('node:fs'),path=require('node:path');
const {execFileSync}=require('node:child_process');
const files=require('../../../scripts/deploy/package-receipt-files.cjs');
const {targetForSignature}=require('./package-cd-failed-build.cjs');
const {canonicalPackageOwner}=require('./package-cd-dispatcher.cjs');
const {parsePipelineExecution}=require('../src/package-cd-report.cjs');
const schema=require('./package-cd-unstarted-build.schema.json');
const git=(directory,args)=>execFileSync('git',args,{cwd:directory,encoding:'utf8',timeout:60000,stdio:['ignore','pipe','pipe'],env:{...process.env,GIT_TERMINAL_PROMPT:'0'}}).trim();
function readRequest(file){
 const held=files.read(file);if(!held)throw Error('Private unstarted-build request required');
 const value=JSON.parse(held.bytes);
 if(!value||Object.keys(value).sort().join(',')!==schema.required.slice().sort().join(','))throw Error('Closed unstarted-build request required');
 for(const [name,rule]of Object.entries(schema.properties)){
  const item=value[name];
  if(rule.type==='integer'?!Number.isSafeInteger(item)||item<rule.minimum:typeof item!=='string'||rule.const&&item!==rule.const||rule.pattern&&!new RegExp(rule.pattern).test(item))throw Error('Invalid unstarted-build request');
 }
 return{value,assertUnchanged:()=>files.unchanged(file,held)};
}
// A never-started run is preserved as a never-started run. This admission does
// not fabricate a failed command, close native work, change gates, or build.
async function preserveUnstartedBuild({config,target,stateFile,requestFile,nextSource,signature,readBuildGate,assertNativeUnstarted,assertRecoveryClosed}){
 const request=readRequest(requestFile),value=request.value;
 if(process.platform!=='darwin'||config.branch!=='master'||target.platform&&target.platform!=='darwin'||
    stateFile!==path.join(config.stateDirectory,target.id+'.json')||value.targetId!==target.id||value.nextSourceCommit!==nextSource||
    files.hash(Buffer.from(signature))!==value.nextSignatureSha256)throw Error('Exact unstarted-build source and plan required');
 const original=files.read(stateFile);if(!original)throw Error('Original unstarted build unavailable');
 const state=JSON.parse(original.bytes);targetForSignature(config,target,state.signature);
 parsePipelineExecution(state.execution);
 const run=state.execution.run;
 if(state.id!==target.id||state.package!==target.package||state.phase!=='paused'||state.stage!=='build'||state.sha!==value.sourceCommit||
    run.id!==value.runId||run.pipelineId!==(config.report?.runner||config.report?.key?.replace(/^package-cd:/,'')||'agle')+':'+target.id||run.sourceCommit!==state.sha||run.status!=='paused'||run.startedAt!==null||run.completedAt!==null||
    state.execution.attempts.length||state.execution.attemptsTruncated!==false||!Array.isArray(state.completedStages)||state.completedStages.length||
    state.error||state.failedAt||state.failureCommandClosed!==undefined||state.nativeClosureUnconfirmed||state.recovery!==undefined||
    state.capacityBeforeFetch||state.legacyPublicationSettlement!==undefined||state.legacyStageMigrationRequired||
    state.sha===nextSource||typeof assertNativeUnstarted!=='function'||typeof assertRecoveryClosed!=='function')throw Error('Only an unchanged held build with no command may be prepared');
 const gate=async()=>{const g=await readBuildGate();if(g.enabled!==false||g.revision!==value.expectedBuildRevision)throw Error('Original disabled Build revision required');return g;};
 await gate();
 let proof;
 const assertUnchanged=(inspectSource=true)=>{
  request.assertUnchanged();files.unchanged(stateFile,original);assertRecoveryClosed();
  const native=assertNativeUnstarted(state.execution.run.createdAt,nextSource);
  if(native?.kind!=='package-dispatch-unstarted-v1'||native.owner!==canonicalPackageOwner(target)||native.targetId!==target.id||native.successorSource!==nextSource)throw Error('Original unstarted native package custody required');
  if(proof&&JSON.stringify(native)!==JSON.stringify(proof))throw Error('Unstarted package custody changed');proof=native;
  if(inspectSource&&(git(target.directory,['rev-parse','HEAD'])!==state.sha||git(target.directory,['status','--porcelain','--untracked-files=normal'])))throw Error('Unstarted source changed');
 };
 assertUnchanged();
 const parent=path.join(config.stateDirectory,'recovery','unstarted-builds');
 for(const directory of [path.join(config.stateDirectory,'recovery'),parent,path.join(parent,target.id)]){
  try{fs.mkdirSync(directory,{mode:0o700});}catch(error){if(error.code!=='EEXIST')throw error;}files.directory(directory,true);
 }
 const archive=path.join(parent,target.id,files.hash(Buffer.from(JSON.stringify([value.runId,original.sha256,value.nextSourceCommit,signature]))));
 try{fs.mkdirSync(archive,{mode:0o700});}catch(error){if(error.code!=='EEXIST')throw error;}files.directory(archive,true);
 const keep=(leaf,bytes)=>{const file=path.join(archive,leaf),saved=files.read(file);if(saved){if(!saved.bytes.equals(bytes))throw Error('Original unstarted-build archive differs');}else files.exclusive(file,bytes);return{file,held:files.read(file)};};
 const saved=keep('unstarted-state.json',original.bytes);
 const admission=keep('admission.json',Buffer.from(JSON.stringify({kind:'aglit-package-cd-unstarted-build-admission-v1',request:value,stateFile,stateSha256:original.sha256,signature,native:proof,integration:'requires-normal-exact-fetch-and-fast-forward',buildStarted:false})+'\n'));
 await gate();assertUnchanged();
 const guarded=(inspectSource=true)=>{assertUnchanged(inspectSource);files.unchanged(saved.file,saved.held);files.unchanged(admission.file,admission.held);};
 return{stateFile,signature,nextSource,assertUnchanged:guarded,assertGate:gate,archiveFile:saved.file,prepareOnly:true};
}
module.exports={readRequest,preserveUnstartedBuild};
