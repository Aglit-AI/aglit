'use strict';
const {parsePipelineExecution}=require('../src/package-cd-report.cjs');
const policySchema=require('./package-cd-automatic-retry.schema.json');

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
  if(!scripts.includes(script)||!Number.isInteger(intervalSeconds)||intervalSeconds<15||intervalSeconds>3600||!Number.isFinite(now)||
    !(['attention','build-failed'].includes(state.phase)||state.phase==='waiting'&&state.error)||state.failureCommandClosed!==true||
    state.nativeClosureUnconfirmed===true||state.signature!==signature||state.sha!==sourceCommit||!/^[a-f0-9]{40}$/.test(sourceCommit||'')||
    typeof state.failedAt!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(state.failedAt))return {due:false};
  const index=stage==='build'?-1:target.stages.indexOf(stage);
  if(stage!=='build'&&index<0||JSON.stringify(state.completedStages)!==JSON.stringify(stage==='build'?[]:target.stages.slice(0,index)))return {due:false};
  const failedAt=Date.parse(state.failedAt);
  if(!Number.isFinite(failedAt)||failedAt>now)return {due:false};
  let ordinal=1;
  if(state.execution!==undefined){
    let execution;try{execution=parsePipelineExecution(state.execution);}catch{return {due:false};}
    const steps=[{id:'build',script:target.buildScript??'build'},...target.stages.map(id=>({id,script:id==='default'?'deploy':'deploy:'+id}))];
    if(execution.run.sourceCommit!==sourceCommit||execution.run.pipelineId!==runnerId+':'+target.id||JSON.stringify(execution.steps.map(({id,script})=>({id,script})))!==JSON.stringify(steps))return {due:false};
    const latest=execution.attempts.filter(attempt=>attempt.stepId===stage).sort((a,b)=>b.attempt-a.attempt)[0];
    if(!latest||latest.status!=='blocked'||latest.exitCode===null&&latest.signal===null||latest.completedAt===null||Date.parse(latest.completedAt)>failedAt)return {due:false};
    ordinal=latest.attempt;
  }
  const delayMs=Math.max(intervalSeconds*1000,Math.min(3600000,60000*2**Math.min(6,ordinal-1)));
  return {due:now-failedAt>=delayMs,delayMs,stage,failedAt:state.failedAt};
}
module.exports={automaticRetryScripts,automaticRetryDecision};
