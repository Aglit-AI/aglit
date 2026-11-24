#!/usr/bin/env node
'use strict';
// Isolated native custody/control-flow fixture. Never builds or publishes an app.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {spawnSync,execFileSync}=require('node:child_process');
const assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../..');
const files=require('../deploy/package-receipt-files.cjs');
const custody=require('../deploy/customer-controller-windows-custody.cjs');
const policy=require('../deploy/package-source-policy.cjs');
const config=require('../../packages/pipeline-app/scripts/package-pipeline-config.cjs');
async function main(){
 assert.equal(process.platform,'win32');
 const fixture=process.argv[2];
 assert.equal(process.argv.length,3);
 assert.equal(typeof fixture,'string');
 assert.equal(path.resolve(fixture),fixture);
 assert.match(path.basename(fixture),/^source-policy-windows-fixture-[a-f0-9-]{36}$/);
 assert.equal(fs.existsSync(fixture),false);
 const source=execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8',windowsHide:true}).trim();
 const target={id:'windows-source-policy-fixture',directory:root,package:'packages/desktop-app',platform:'win32'};
 target.pipelinePlan=config.targetPipeline(root,target,source,[root]);
 assert.equal(target.pipelinePlan.sourcePolicy,'finish-admitted');
 assert.match(target.pipelinePlan.sourcePolicyFile,/windows-publication-source-policy\.json$/);
 target.stages=target.pipelinePlan.steps.slice(1).map(step=>step.id);
 const cd=require('../../packages/pipeline-app/scripts/package-cd.cjs'),failed=require('../../packages/pipeline-app/scripts/package-cd-failed-build.cjs'),signatureConfig={branch:'master',stateDirectory:fixture};
 const canonicalSignature=cd.releaseSignature(signatureConfig,target);
 assert.equal(cd.releaseSignature(signatureConfig,failed.targetForSignature(signatureConfig,target,canonicalSignature)),canonicalSignature);
 const hostTarget={...target,id:'windows-host-source-policy-fixture',package:'packages/host-app'};hostTarget.pipelinePlan=config.targetPipeline(root,hostTarget,source,[root]);hostTarget.stages=hostTarget.pipelinePlan.steps.slice(1).map(step=>step.id);
 const hostSignature=cd.releaseSignature(signatureConfig,hostTarget);
 assert.equal(cd.releaseSignature(signatureConfig,failed.targetForSignature(signatureConfig,hostTarget,hostSignature)),hostSignature);
 let deniedSignatures=0;const rejectSignature=mutate=>{const value=JSON.parse(hostSignature);mutate(value);assert.throws(()=>failed.targetForSignature(signatureConfig,hostTarget,JSON.stringify(value)));deniedSignatures++;};
 rejectSignature(value=>{const p=value.find(v=>v&&typeof v==='object'&&Object.hasOwn(v,'windowsPublicationSourcePolicy'));delete p.windowsPublicationSourcePolicy;p.macPublicationSourcePolicy='finish-admitted';});
 rejectSignature(value=>value.find(v=>v&&typeof v==='object'&&Object.hasOwn(v,'windowsPublicationSourcePolicy')).unknown=true);
 rejectSignature(value=>value.find(v=>v&&typeof v==='object'&&Object.hasOwn(v,'windowsPublicationSourcePolicy')).windowsPublicationSourcePolicy='other');
 const commandSteps=value=>value.find(v=>v&&typeof v==='object'&&Object.hasOwn(v,'pipelineCommands')).pipelineCommands;
 rejectSignature(value=>commandSteps(value).find(step=>step.employeeId).platform='darwin');
 rejectSignature(value=>commandSteps(value)[0].employeeId='employee-fixture');
 rejectSignature(value=>commandSteps(value).find(step=>step.employeeId).script='deploy');
 rejectSignature(value=>commandSteps(value)[0].unknown=true);
 assert.equal(policy.selected(target),true);
 assert.equal(policy.selected({...target,platform:'darwin'}),false);
 const legacy=config.targetPipeline(root,target,'941fa1046738421d1bb626cd81e035d4dce86ca0',[root]);
 assert.equal(legacy.sourcePolicy,'latest-relevant');
 assert.equal(config.macPublicationPolicy(root,target.package,source).policy,'finish-admitted');
 custody.createPrivateWindowsChild(path.dirname(fixture),fixture);
 const {consumeRecovery,createRecoveryJournal}=require('../../packages/pipeline-app/scripts/package-cd-recovery.cjs');
 const {DatabaseSync}=require('node:sqlite');
 let retryChecks=0;
 for(const [name,original,signature,changedInput] of [
  ['desktop',target,canonicalSignature,false],['host',hostTarget,hostSignature,false],
  ['changed-input',target,canonicalSignature,true],
 ]){
  const directory=path.join(fixture,'retry-'+name);custody.createPrivateWindowsChild(fixture,directory);
  const {pipelinePlan,...raw}=original;
  if(changedInput)raw.nativeBuildInput=path.join(directory,'different-native-input.json');
  const retryConfig={...signatureConfig,targets:[raw]};
  const failedAt=new Date().toISOString(),request={action:'retry',requestId:crypto.randomUUID(),targetId:raw.id,sourceCommit:source,stage:'canary',failedAt,requestedAt:failedAt};
  const retained={phase:'attention',sha:source,stage:'canary',failedAt,signature,completedStages:['build']};
  const selected=cd.targetForRecovery(retryConfig,raw,retained);
  assert.equal(Object.hasOwn(raw,'pipelinePlan'),false);
  const queue=new DatabaseSync(path.join(directory,'runner-lock.sqlite'));queue.exec('BEGIN EXCLUSIVE');
  const journal=createRecoveryJournal(directory);let admissionCalls=0,lastReport;
  try{
   const result=await consumeRecovery({request,target:selected,state:retained,signature:cd.releaseSignature(retryConfig,selected),sourceCommit:source,journal,readState:()=>retained,
    report:async value=>{lastReport=value;},
    admit:async()=>{admissionCalls++;return{allowed:false,reason:'native-work-active'};},
    execute:async()=>{throw Error('Fixture must not execute a package command');},
   });
   assert.equal(result.retried,false);assert.equal(result.hold,!changedInput);
   assert.equal(admissionCalls,changedInput?0:1);
   assert.equal(lastReport.reason,changedInput?'configuration-changed':'native-work-active');
   if(!changedInput)assert.equal(journal.get(request.requestId),undefined);
   retryChecks++;
  }finally{journal.close();queue.close();}
 }
 assert.throws(()=>cd.targetForRecovery({...signatureConfig,targets:[target]},target,{phase:'attention',sha:'unknown'}));
 const stateFile=path.join(fixture,'fixture-state.json');
 const runId=crypto.randomUUID(),buildAttemptId=crypto.randomUUID();
 const state={fixtureOnly:true,id:target.id,package:target.package,sha:source,
  signature:canonicalSignature,sourcePolicyEligible:true,
  execution:{run:{id:runId,sourceCommit:source},attempts:[{
   id:buildAttemptId,runId,stepId:'build',status:'running',startedAt:new Date().toISOString()
  }]}};
 const save=()=>files.replace(stateFile,Buffer.from(JSON.stringify(state)+'\n'),files.read(stateFile));
 custody.writePrivateWindowsFile(stateFile,Buffer.from(JSON.stringify(state)+'\n'));
 const reference=policy.admit({state,target,stateFile});
 state.sourceAdmission=reference;save();
 const beforeEnvironment={admission:process.env[policy.ENV],source:process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT};
 try{
  process.env[policy.ENV]=JSON.stringify(reference);process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT=source;
  const reservation=await require('../deploy/package-build-receipt.cjs').begin({packageName:'desktop-app',platform:'win',sourceRoot:root,source,version:require('../deploy/package-release-version.cjs').packageVersion(root,'desktop-app',source,true),stateFile:require('../deploy/package-build-receipt.cjs').stateFile(root,'desktop-app'),home:fixture,selectReceipt:false});
  const originalFile=path.join(path.dirname(reservation.evidence),'original-operation.json'),original=files.read(originalFile);
  assert.ok(original);const originalValue=JSON.parse(original.bytes);
  assert.equal(originalValue.state,'building');assert.equal(originalValue.source,source);
  assert.deepEqual(originalValue.sourceAdmission.reference,reference);
  assert.equal(originalValue.sourceAdmission.admission.platform,'win');
  assert.ok(Date.parse(originalValue.sourceAdmission.admission.admittedAt)<=Date.parse(originalValue.createdAt));
  await reservation.finish(false);files.unchanged(originalFile,original);
  assert.equal(JSON.parse(files.read(reservation.evidence).bytes).state,'build-attention');
  assert.equal(fs.existsSync(path.join(path.dirname(reservation.evidence),'built-package-receipt.json')),false);
 }finally{
  if(beforeEnvironment.admission===undefined)delete process.env[policy.ENV];else process.env[policy.ENV]=beforeEnvironment.admission;
  if(beforeEnvironment.source===undefined)delete process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT;else process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT=beforeEnvironment.source;
 }
 const env={...process.env,AGLIT_PACKAGE_CD_SOURCE_COMMIT:source,[policy.ENV]:JSON.stringify(reference)};
 const child=spawnSync(process.execPath,['-e',
  "const p=require(process.argv[1]);const a=p.buildAdmission(process.argv[2],'desktop-app','win');process.stdout.write(JSON.stringify({source:a.admission.source,platform:a.admission.platform}));",
  path.join(root,'scripts/deploy/package-source-policy.cjs'),root],
  {cwd:root,env,encoding:'utf8',windowsHide:true,timeout:60000});
 assert.equal(child.error,undefined);
 assert.equal(child.status,0,child.stderr);
 assert.deepEqual(JSON.parse(child.stdout),{source,platform:'win'});
 Object.assign(state.execution.attempts[0],{status:'succeeded',exitCode:child.status,completedAt:new Date().toISOString()});
 save();
 assert.equal(policy.controllerAdmission(state,target),true);
 const successor='941fa1046738421d1bb626cd81e035d4dce86ca0';
 assert.equal(policy.observeSuccessor(state,target,successor,true),true);
 assert.equal(state.queuedSource,successor);
 assert.equal(policy.observeSuccessor(state,target,successor,false),true);
 assert.equal(Object.hasOwn(state,'queuedSource'),false);
 assert.equal(policy.controllerAdmission({...state,sourceAdmission:undefined},target),false);
 assert.throws(()=>policy.admit({state:{...state,sourcePolicyEligible:false},target,stateFile}));
 const previous=process.env[policy.ENV],previousSource=process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT;
 try{
  process.env[policy.ENV]=JSON.stringify(reference);
  process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT=source;
  assert.throws(()=>policy.buildAdmission(root,'desktop-app','mac'));
  process.env[policy.ENV]=JSON.stringify({...reference,unknown:true});
  assert.throws(()=>policy.buildAdmission(root,'desktop-app','win'));
 }finally{
  if(previous===undefined)delete process.env[policy.ENV];else process.env[policy.ENV]=previous;
  if(previousSource===undefined)delete process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT;else process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT=previousSource;
 }
 const genuine=state.sourceAdmission;
 state.sourceAdmission={...genuine,sha256:'0'.repeat(64)};save();
 assert.throws(()=>policy.controllerAdmission(state,target));
 state.sourceAdmission=genuine;save();
 assert.equal(policy.controllerAdmission(state,target),true);
 console.log(JSON.stringify({kind:'aglit-windows-source-admission-fixture-v1',source,
  nativeChildExit:child.status,canonicalWindowsSignature:true,canonicalWindowsEmployeeCommands:true,signatureNegativeChecks:deniedSignatures,retryChecks,originalPolicyRetryReachesNativeAdmission:true,changedRetryInputRejected:true,originalWindowsBuildRecordCaptured:true,abortedBuildNotQualified:true,legacyWindowsUnqualified:true,macPolicyPreserved:true,
  queuedSuccessorPreservesAdmission:true,missingAdmissionUnqualified:true,
  retrospectiveAdmissionRejected:true,wrongPlatformRejected:true,
  unknownReferenceRejected:true,changedStateReferenceRejected:true,
  appBuilt:false,published:false}));
}
main().catch(error=>{console.error(error.stack);process.exitCode=1;});
