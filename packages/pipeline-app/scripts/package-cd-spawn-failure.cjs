'use strict';
// Deny-only historical admission. A failed spawn is never inferred from a PID
// lookup alone: the caller must hold the package lane and its closed predecessor.
const {execFileSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const {parsePipelineExecution}=require('../src/package-cd-report.cjs');
const RECIPES=Object.freeze({
 'packages/pipeline-app/scripts/package-cd-storage.cjs':'1064a91a10ea8d72938e17092c658129735e81038292363500aed139d71a1166',
 'packages/pipeline-app/scripts/package-cd.cjs':'c38a275df13e9860aa19b1fb4a5c269c9c3e4c1fcca0e212ea181c01ec190076',
 'packages/pipeline-app/scripts/package-cd-executions.cjs':'1b532b84be5a1fa3146ddccc1064f4e1ec0ee33f41c4b8cf871985472dd11652',
 'scripts/deploy/native-package-manager.cjs':'18f7cddc988c3eb724827cc7b945f3716c71d770e667e8d04af01f87fd6c4bbe',
});
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const need=value=>{if(!value)throw Error('Original native spawn failure proof unavailable');};
const instant=value=>typeof value==='string'&&Number.isFinite(Date.parse(value));
function legacySpawnFailure(state){
 return state.phase==='build-failed'&&state.stage==='build'&&state.failureCommandClosed===false&&
  state.nativeClosureUnconfirmed!==true&&state.error==='spawn pnpm ENOENT';
}
function admitLegacySpawnFailure({config,target,state,predecessor}){
 if(!legacySpawnFailure(state))return null;
 need(process.platform==='darwin'&&config.branch==='master'&&config.report?.key==='package-cd:agle'&&
  target.platform==='darwin'&&['desktop-mac','host-mac'].includes(target.id));
 require('../src/device-pipeline-local-execution.cjs').assertLocalPipelineExecutionConfigured();
 parsePipelineExecution(state.execution);
 const attempt=state.execution.attempts.at(-1);
 need(state.execution.run.sourceCommit===state.sha&&attempt?.stepId==='build'&&attempt.status==='unknown'&&
  attempt.exitCode===null&&attempt.signal===null&&attempt.task===undefined&&instant(attempt.startedAt)&&instant(attempt.completedAt));
 // These fields come from the durable dispatcher while the successor owns its
 // actual package lane, not from an operator-supplied recovery request.
 need(predecessor.status==='closed'&&predecessor.target_id===target.id&&predecessor.target_source_commit===state.sha&&
  predecessor.owner===target.package.replace('packages/','')&&predecessor.exit_code===1&&predecessor.exit_signal===null&&
  predecessor.successor_source!==state.sha&&Number.isSafeInteger(predecessor.worker_pid)&&predecessor.worker_pid>1&&
  typeof predecessor.worker_birth==='string'&&predecessor.worker_birth.length>0&&instant(predecessor.created_at)&&instant(predecessor.finished_at)&&
  Date.parse(predecessor.created_at)<=Date.parse(attempt.startedAt)&&Date.parse(attempt.startedAt)<=Date.parse(attempt.completedAt)&&
  Date.parse(attempt.completedAt)<=Date.parse(state.failedAt)&&Date.parse(state.failedAt)<=Date.parse(predecessor.finished_at));
 const options={cwd:target.directory,encoding:'utf8',timeout:5000,maxBuffer:1024*1024,stdio:['ignore','pipe','pipe'],
  env:{...process.env,GIT_OPTIONAL_LOCKS:'0',GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0',GCM_INTERACTIVE:'never'}};
 need(/^[a-f0-9]{40}$/.test(state.sha));
 // The understood old recipe rejects the native error before close is emitted.
 // Its literal spawn ENOENT is generated only when pnpm never acquired a PID.
 // An unknown recipe, shell wrapper or arbitrary package exit cannot qualify.
 for(const [file,expected]of Object.entries(RECIPES)){
  const bytes=execFileSync('/usr/bin/git',['--no-optional-locks','show',state.sha+':'+file],{...options,encoding:null});
  need(hash(bytes)===expected);
 }
 const raw=execFileSync('/bin/ps',['-axo','pid=,ppid=,pgid='],options);
 const lines=raw.trim().split('\n');need(lines.length<=32768);
 for(const line of lines){
  const row=/^\s*(\d+)\s+(\d+)\s+(\d+)\s*$/.exec(line);need(row);
  need(!row.slice(1).map(Number).includes(predecessor.worker_pid));
 }
 return {kind:'aglit-native-spawn-before-child-failure-v1',command:'pnpm',errorCode:'ENOENT',packageCommandStarted:false,
  sourceCommit:state.sha,recipeSha256:RECIPES,stepAttemptId:attempt.id,
  worker:{pid:predecessor.worker_pid,birth:predecessor.worker_birth,exitCode:1},workerAndGroupAbsent:true};
}
module.exports={legacySpawnFailure,admitLegacySpawnFailure};
