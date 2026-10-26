'use strict';
const {parsePipelineExecution}=require('../src/package-cd-report.cjs');
const {createHash}=require('node:crypto');
const policySchema=require('./package-cd-automatic-retry.schema.json');
const capacitySchema=require('./package-cd-capacity-wait.schema.json');
const signatureHash=value=>createHash('sha256').update(value).digest('hex');

function recordedCapacityWait(state,value=state.capacityWait) {
  const keys=value&&typeof value==='object'?Object.keys(value).sort().join(','):'';
  const beforeSpawn=value?.commandStarted===false;
  const expected=[...capacitySchema.required,...(beforeSpawn?['commandStarted']:[])].sort().join(',');
  return Boolean(value&&typeof value==='object'&&!Array.isArray(value)&&
    keys===expected&&
    value.version===capacitySchema.properties.version.const&&capacitySchema.properties.reason.enum.includes(value.reason)&&
    typeof value.sourceCommit==='string'&&new RegExp(capacitySchema.properties.sourceCommit.pattern).test(value.sourceCommit)&&
    typeof value.signatureSha256==='string'&&new RegExp(capacitySchema.properties.signatureSha256.pattern).test(value.signatureSha256)&&
    typeof value.failedAt==='string'&&Number.isFinite(Date.parse(value.failedAt))&&new Date(value.failedAt).toISOString()===value.failedAt&&
    state.phase==='waiting'&&state.stage==='build'&&state.failureCommandClosed===true&&state.nativeClosureUnconfirmed!==true&&
    state.sha===value.sourceCommit&&state.failedAt===value.failedAt&&typeof state.signature==='string'&&signatureHash(state.signature)===value.signatureSha256);
}

/** Only storage.run's no-child admission failure or its validated capacity
 * frame and positively closed wrapper can create this record. */
function capacityWaitRecord(state,error) {
  const beforeSpawn=error.packageCommandStarted===false&&error.packageCommandPreSpawn===true&&
    error.packageCommandExitCode===undefined&&error.packageCommandSignal===undefined;
  const wrapper=error.packageCommandStarted===true&&error.packageCommandExitCode===75&&error.packageCommandSignal===null;
  if((!beforeSpawn&&!wrapper)||error.packageCommandClosed!==true||error.nativeClosureUnconfirmed===true||
    !capacitySchema.properties.reason.enum.includes(error.capacityReason)||typeof state.signature!=='string')return undefined;
  const value={version:1,reason:error.capacityReason,sourceCommit:state.sha,signatureSha256:signatureHash(state.signature),failedAt:state.failedAt,...(beforeSpawn?{commandStarted:false}:{})};
  return recordedCapacityWait(state,value)?value:undefined;
}

/** Package opt-in only selects configured scripts; it cannot add a command. */
function automaticRetryScripts(pkg,buildScript='build') {
  const value=pkg.aglitPipeline;
  if(value===undefined)return [];
  const list=policySchema.properties.retryScripts,item=list.items;
  const validScript=script=>typeof script==='string'&&script.length<=item.maxLength&&new RegExp(item.pattern).test(script)&&
    typeof pkg.scripts?.[script]==='string'&&Boolean(pkg.scripts[script].trim());
  const validList=scripts=>Array.isArray(scripts)&&scripts.length<=list.maxItems&&new Set(scripts).size===scripts.length&&scripts.every(validScript);
  if(!value||typeof value!=='object'||Array.isArray(value)||policySchema.required.some(key=>!Object.hasOwn(value,key))||
    Object.keys(value).some(key=>!Object.hasOwn(policySchema.properties,key))||!validList(value.retryScripts))throw Error('Invalid package pipeline retry policy');
  const mapping=value.retryScriptsByBuild;
  if(mapping!==undefined&&(!mapping||typeof mapping!=='object'||Array.isArray(mapping)||
    Object.keys(mapping).length>policySchema.properties.retryScriptsByBuild.maxProperties||
    Object.entries(mapping).some(([build,scripts])=>!validScript(build)||!validList(scripts))))throw Error('Invalid package pipeline retry policy');
  return [...new Set([...value.retryScripts,...(mapping&&Object.hasOwn(mapping,buildScript)?mapping[buildScript]:[])])];
}

/** Read-only decision under the existing package lane. Native admission and
 * fresh gates are still checked by the caller and release command boundary. */
function automaticRetryDecision({state,target,signature,sourceCommit,intervalSeconds,pkg,runnerId,now=Date.now()}) {
  const scripts=automaticRetryScripts(pkg,target.buildScript??'build'),stage=state.stage;
  const script=stage==='build'?target.buildScript??'build':stage==='default'?'deploy':'deploy:'+stage;
  const capacityWait=recordedCapacityWait(state);
  if(state.capacityWait!==undefined&&!capacityWait)return {due:false};
  if(!Number.isInteger(intervalSeconds)||intervalSeconds<15||intervalSeconds>3600||!Number.isFinite(now)||
    !(['attention','build-failed'].includes(state.phase)||state.phase==='waiting'&&state.error)||state.failureCommandClosed!==true||
    state.nativeClosureUnconfirmed===true||state.signature!==signature||state.sha!==sourceCommit||!/^[a-f0-9]{40}$/.test(sourceCommit||'')||
    typeof state.failedAt!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(state.failedAt))return {due:false};
  const index=stage==='build'?-1:target.stages.indexOf(stage);
  if(stage!=='build'&&index<0||JSON.stringify(state.completedStages)!==JSON.stringify(stage==='build'?[]:target.stages.slice(0,index)))return {due:false};
  const failedAt=Date.parse(state.failedAt);
  if(!Number.isFinite(failedAt)||failedAt>now)return {due:false};
  let ordinal=1,capacityDeferred=false;
  if(state.execution!==undefined){
    let execution;try{execution=parsePipelineExecution(state.execution);}catch{return {due:false};}
    const steps=[{id:'build',script:target.buildScript??'build'},...target.stages.map(id=>({id,script:id==='default'?'deploy':'deploy:'+id}))];
    if(execution.run.sourceCommit!==sourceCommit||execution.run.pipelineId!==runnerId+':'+target.id||JSON.stringify(execution.steps.map(({id,script})=>({id,script})))!==JSON.stringify(steps))return {due:false};
    const latest=execution.attempts.filter(attempt=>attempt.stepId===stage).sort((a,b)=>b.attempt-a.attempt)[0];
    const beforeSpawn=capacityWait&&state.capacityWait.commandStarted===false;
    if(!latest){if(!beforeSpawn)return {due:false};}
    else if(latest.status!=='blocked'||!beforeSpawn&&latest.exitCode===null&&latest.signal===null||latest.completedAt===null||Date.parse(latest.completedAt)>failedAt)return {due:false};
    ordinal=latest?.attempt??1;
    capacityDeferred=beforeSpawn||capacityWait&&latest.exitCode===75&&latest.signal===null;
  }
  if(!scripts.includes(script)&&!capacityDeferred)return {due:false};
  const delayMs=capacityDeferred?intervalSeconds*1000:Math.max(intervalSeconds*1000,Math.min(3600000,60000*2**Math.min(6,ordinal-1)));
  return {due:now-failedAt>=delayMs,delayMs,stage,failedAt:state.failedAt,...(capacityDeferred?{capacityDeferred:true}:{})};
}
module.exports={automaticRetryScripts,automaticRetryDecision,capacityWaitRecord};
