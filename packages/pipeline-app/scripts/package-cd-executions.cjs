'use strict';
const {randomUUID}=require('node:crypto');
const {commandLog}=require('./package-cd-command-log.cjs');
const {parsePipelineExecution,parsePipelineRunPacket,parsePipelineLogPacket}=require('../src/package-cd-report.cjs');

// This observer never admits, retries, or changes the outcome of a command.
function executionRecorder({state,target,runnerId,persist,publishRun,publishLog}) {
  const now=()=>new Date().toISOString();
  const steps=target.pipelinePlan?.steps ?? [{id:'build',script:target.buildScript??'build'},...target.stages.map(id=>({id,script:id==='default'?'deploy':'deploy:'+id}))];
  let execution=state.execution;
  try {parsePipelineExecution(execution);if(execution.run.sourceCommit!==state.sha||execution.run.pipelineId!==runnerId+':'+target.id||JSON.stringify(execution.steps)!==JSON.stringify(steps))execution=undefined;}catch{execution=undefined;}
  if(!execution)execution={run:{id:randomUUID(),pipelineId:runnerId+':'+target.id,sourceCommit:state.sha,status:'queued',createdAt:now(),startedAt:null,completedAt:null},steps,attempts:[],attemptsTruncated:false};
  if(target.pipelinePlan){
    const plan=target.pipelinePlan, byId=new Map(steps.map(step=>[step.id,step]));
    execution.stages=plan.stages.map(stage=>({id:stage.id,name:stage.name??stage.id,command:byId.get(stage.id),...(stage.url?{url:stage.url}:{}),...(stage.text?{text:stage.text}:{}),workflows:(stage.workflows??[]).map(workflow=>byId.get(workflow.id))}));
    execution.config={file:plan.file,sourceCommit:plan.sourceCommit,sha256:plan.sha256,branch:plan.branch};
    parsePipelineExecution(execution);
  }
  for(const attempt of execution.attempts)if(attempt.status==='running')attempt.status='unknown';
  state.execution=execution;
  let pending,timer,dirty=true,activeLog,activeAttempt,disabled=false,lastPublication=0;
  const warn=()=>console.error('Package command execution reporting unavailable; command progress is unchanged.');
  const save=()=>{try{persist();}catch{warn();}};
  function packet(){return parsePipelineRunPacket(JSON.stringify({version:1,runnerId,targetId:target.id,execution,updatedAt:now()}));}
  function flush(){
    if(timer){clearTimeout(timer);timer=undefined;}
    if(disabled||!dirty||pending)return pending??Promise.resolve();
    dirty=false;
    let runPacket,logPacket;
    try {
      runPacket=packet();
      if(activeLog&&activeAttempt)logPacket=parsePipelineLogPacket(JSON.stringify({version:1,runnerId,targetId:target.id,runId:execution.run.id,stepAttemptId:activeAttempt.id,sourceCommit:execution.run.sourceCommit,redactionVersion:1,updatedAt:now(),...activeLog.snapshot()}));
    }catch{warn();return pending;}
    pending=Promise.resolve().then(async()=>{
      // KV permits one write per second to a key, including cached fast steps.
      const delay=Math.max(0,1100-(Date.now()-lastPublication));if(delay)await new Promise(resolve=>setTimeout(resolve,delay));
      await publishRun(runPacket);if(logPacket)await publishLog(logPacket);
    }).catch(()=>{dirty=true;warn();}).finally(()=>{lastPublication=Date.now();pending=undefined;});
    return pending;
  }
  function changed(immediate=false){dirty=true;if(immediate)void flush();else if(!timer){timer=setTimeout(()=>{timer=undefined;void flush();},5000);timer.unref();}}
  function syncStatus(){
    if(disabled)return;
    const run=execution.run;
    const failed=['attention','build-failed'].includes(state.phase)||state.phase==='waiting'&&Boolean(state.error);
    let status=failed?'blocked':state.phase==='paused'?'paused':state.phase==='superseded'?'superseded':state.phase==='idle'&&state.deployedSha===state.sha?
      (steps.every(step=>execution.attempts.filter(item=>item.stepId===step.id).at(-1)?.status==='succeeded')?'succeeded':'unknown'):
      run.startedAt===null?'queued':'running';
    if(status==='running'&&run.startedAt===null)run.startedAt=now();
    const completed=['blocked','succeeded','superseded','cancelled'].includes(status);
    if(run.status!==status||completed&&run.completedAt===null){run.status=status;run.completedAt=completed?now():null;changed(true);}
  }
  function safe(action){try{return action();}catch{disabled=true;if(timer)clearTimeout(timer);warn();}}
  return {
    syncStatus(){safe(syncStatus);},
    async run(stepId,environment,execute,executionKind){
      if(executionKind!==undefined&&executionKind!=='artifact-import')throw Error('Unknown package execution kind');
      let attempt,log;
      const begin=()=>safe(()=>{
        const startedAt=now();
        attempt={...(executionKind?{executionKind}:{}),id:randomUUID(),runId:execution.run.id,stepId,attempt:Math.max(0,...execution.attempts.filter(item=>item.stepId===stepId).map(item=>item.attempt))+1,status:'running',exitCode:null,signal:null,startedAt,completedAt:null,logRef:null};
        attempt.logRef=attempt.id;execution.attempts.push(attempt);
        while(execution.attempts.length>128){const latest=new Map(execution.attempts.map(item=>[item.stepId,item]));const remove=execution.attempts.findIndex(item=>latest.get(item.stepId)!==item);execution.attempts.splice(remove,1);execution.attemptsTruncated=true;}
        execution.run.status='running';execution.run.startedAt??=startedAt;execution.run.completedAt=null;
        log=commandLog({environment,onChange:()=>changed()});activeLog=log;activeAttempt=attempt;
        save();changed(true);
      });
      const finish=(result,error)=>safe(()=>{
        if(!attempt)return;
        const code=error?error.packageCommandExitCode:result?.exitCode,signal=error?error.packageCommandSignal:result?.signal;
        const closed=error?error.packageCommandClosed===true&&!error.nativeClosureUnconfirmed:true;
        log?.finish(closed);attempt.completedAt=now();
        attempt.exitCode=Number.isInteger(code)?code:null;attempt.signal=attempt.exitCode===null&&typeof signal==='string'?signal:null;
        const beforeSpawn=closed&&error?.packageCommandStarted===false&&error?.packageCommandPreSpawn===true;
        if(!error&&result?.artifactImport){if(executionKind!=='artifact-import')throw Error('Import provenance needs an actual import command');attempt.artifactImport=result.artifactImport;}
        attempt.status=attempt.exitCode===0?'succeeded':attempt.exitCode!==null||attempt.signal!==null||beforeSpawn?'blocked':'unknown';
        save();changed(true);
      });
      try{const result=await execute(begin,(name,bytes)=>safe(()=>log?.feed(name,bytes)));finish(result);return result;}
      catch(error){finish(undefined,error);throw error;}
      finally{await pending;await flush();activeLog=undefined;activeAttempt=undefined;}
    },
    async close(){safe(syncStatus);save();await pending;await flush();if(timer){clearTimeout(timer);timer=undefined;}},
  };
}
module.exports={executionRecorder};
