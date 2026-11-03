'use strict';
// Admit one real package build and stop at its ordinary post-build boundary.
// The complete committed plan, gates, recorder and source policy stay in charge.
const fs=require('node:fs'),path=require('node:path');
const {execFileSync}=require('node:child_process');
const cd=require('../../packages/pipeline-app/scripts/package-cd.cjs');
const sourcePolicy=require('./package-source-policy.cjs');
const files=require('./package-receipt-files.cjs');

function readState(file){
 const held=files.read(file);return held?JSON.parse(held.bytes):undefined;
}
function completedBuild(config,target,source,stateFile,state){
 if(!state||state.sha!==source)return null;
 const attempt=state.execution?.attempts.filter(value=>value.stepId==='build').at(-1);
 if(attempt?.status!=='succeeded')return null;
 if(attempt.exitCode!==0||attempt.signal!==null||!Number.isFinite(Date.parse(attempt.completedAt))||
    attempt.runId!==state.execution.run.id||state.execution.run.sourceCommit!==source||
    state.signature!==cd.releaseSignature(config,target))throw Error('Original completed build evidence differs');
 if(target.package==='packages/public-api'){
  if(state.publicApiArtifactImport!==undefined)throw Error('Imported artifacts are not a local builder receipt');
  const plan=target.pipelinePlan,execution=state.execution;
  if(state.id!==target.id||state.package!==target.package||execution.run.pipelineId!==(config.report?.runner||'agle')+':'+target.id||
     execution.config?.sourceCommit!==source||execution.config.file!==plan.file||execution.config.sha256!==plan.sha256||execution.config.branch!==plan.branch||
     JSON.stringify(execution.steps)!==JSON.stringify(plan.steps)||state.sourceAdmission!==undefined)
   throw Error('Completed PublicAPI build execution differs from the committed plan');
  return {runId:execution.run.id,buildAttemptId:attempt.id};
 }
 if(!sourcePolicy.controllerAdmission(state,target))throw Error('Completed build has no original source admission; it cannot be qualified retrospectively');
 const held=files.read(state.sourceAdmission.file),admission=held&&JSON.parse(held.bytes);
 if(!admission||held.sha256!==state.sourceAdmission.sha256||admission.stateFile!==stateFile||
    admission.source!==source||admission.sourceRoot!==target.directory||admission.targetId!==target.id||
    admission.runId!==state.execution.run.id||admission.buildAttemptId!==attempt.id)
  throw Error('Completed build source admission differs');
 return {runId:state.execution.run.id,buildAttemptId:attempt.id,sourceAdmission:state.sourceAdmission};
}
async function runBuildOnly(args){
 const options={};
 for(let index=0;index<args.length;index+=2){
  const key=args[index],value=args[index+1];
  if(!['--config','--target','--source'].includes(key)||Object.hasOwn(options,key)||typeof value!=='string'||value.startsWith('--'))
   throw Error('Usage: package-cd-build-only.cjs --config <absolute-file> --target <configured-id> --source <commit>');
  options[key]=value;
 }
 if(Object.keys(options).length!==3||!path.isAbsolute(options['--config'])||!/^[a-z0-9][a-z0-9-]{0,63}$/.test(options['--target'])||!/^[a-f0-9]{40}$/.test(options['--source']))throw Error('One absolute config, configured target and exact source are required');
 const config=cd.configAt(options['--config']),target=config.targets.find(value=>value.id===options['--target']);
 if(!target)throw Error('Build target is not configured');
 const source=options['--source'];
 if(execFileSync('git',['rev-parse','HEAD'],{cwd:target.directory,encoding:'utf8',timeout:10000}).trim()!==source)throw Error('Configured source checkout differs from the requested commit');
 cd.applyPackagePipeline(target,target.directory,source,config);
 if(target.package==='packages/public-api'){
  if(target.pipelinePlan?.file!=='packages/public-api/.aglit/pipelines.yaml'||target.pipelinePlan.steps[0]?.id!=='build')
   throw Error('The complete committed PublicAPI pipeline is required');
 }else if(!sourcePolicy.selected(target)||!sourcePolicy.buildInputConfigured(target))throw Error('A configured native build with committed finish-admitted policy is required');
 fs.mkdirSync(config.stateDirectory,{recursive:true,mode:0o700});
 const stateFile=path.join(config.stateDirectory,target.id+'.json');
 const before=readState(stateFile),existing=completedBuild(config,target,source,stateFile,before);
 if(existing)return {kind:'aglit-package-cd-build-only-v1',status:'succeeded',targetId:target.id,sourceCommit:source,stateFile,reused:true,...existing};
 let admitted=false;
 try{
  await cd.release(config,target,false,()=>admitted,{sourceCommit:source,onCommand:()=>{admitted=true;}});
 }catch(error){
  // Only positive pre-spawn capacity refusal may become a no-command defer.
  if(!(error.capacityReason&&error.packageCommandStarted===false&&error.packageCommandClosed===true&&error.packageCommandPreSpawn===true))throw error;
  const state=readState(stateFile);
  return {kind:'aglit-package-cd-build-only-v1',status:'deferred',targetId:target.id,sourceCommit:source,stateFile,commandStarted:false,phase:state?.phase,reason:'capacity'};
 }
 const state=readState(stateFile),completed=completedBuild(config,target,source,stateFile,state);
 if(completed)return {kind:'aglit-package-cd-build-only-v1',status:'succeeded',targetId:target.id,sourceCommit:source,stateFile,reused:false,...completed};
 if(!admitted&&state&&['paused','waiting'].includes(state.phase)&&state.stage==='build')
  return {kind:'aglit-package-cd-build-only-v1',status:'deferred',targetId:target.id,sourceCommit:source,stateFile,commandStarted:false,phase:state.phase,reason:state.phase==='paused'?'build-paused':state.error?'capacity-or-admission':'build-not-admitted'};
 throw Error('Build did not produce a verified completed attempt and required source evidence; inspect normal package state');
}
if(require.main===module)runBuildOnly(process.argv.slice(2)).then(result=>{console.log(JSON.stringify(result));if(result.status==='deferred')process.exitCode=75;}).catch(error=>{console.error(error.message);process.exitCode=1;});
module.exports={runBuildOnly};
