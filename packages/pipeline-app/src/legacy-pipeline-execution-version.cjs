'use strict';
// Observation ordering only. These packets never authorize commands or retries.
const {parsePipelineExecution}=require('./package-cd-report.cjs');
const {createHash}=require('node:crypto');
const schema=require('./legacy-pipeline-execution-version.schema.json');
const terminal=new Set(['succeeded','blocked','cancelled','superseded']);
const ordered=value=>Array.isArray(value)?value.map(ordered):value&&typeof value==='object'
 ?Object.fromEntries(Object.keys(value).sort().map(key=>[key,ordered(value[key])])):value;
const equal=(left,right)=>JSON.stringify(ordered(left))===JSON.stringify(ordered(right));
const except=(value,names)=>Object.fromEntries(Object.entries(value).filter(([key])=>!names.includes(key)));
const known=(older,newer,key)=>older[key]===null||equal(older[key],newer[key]);
function forward(older,newer){
 if(older.attemptsTruncated||newer.attemptsTruncated||older.attempts.length>newer.attempts.length||
    !equal(except(older,['run','attempts']),except(newer,['run','attempts']))||
    !equal(except(older.run,['status','startedAt','completedAt']),except(newer.run,['status','startedAt','completedAt']))||
    !known(older.run,newer.run,'startedAt')||!known(older.run,newer.run,'completedAt'))return false;
 // A recorded terminal run is immutable here. A retry lineage must be proven
 // separately; a changed aggregate status alone cannot establish that lineage.
 if(terminal.has(older.run.status))return equal(older,newer);
 if(newer.run.status==='queued'&&older.run.status!=='queued')return false;
 const observed=Math.max(...[older.run.createdAt,older.run.startedAt,...older.attempts.flatMap(attempt=>[attempt.startedAt,attempt.completedAt])].filter(Boolean).map(Date.parse));
 if(newer.attempts.slice(older.attempts.length).some(attempt=>!attempt.startedAt||Date.parse(attempt.startedAt)<observed))return false;
 for(let index=0;index<older.attempts.length;index++){
  const old=older.attempts[index],next=newer.attempts[index];
  if(equal(old,next))continue;
  if(terminal.has(old.status)||old.completedAt!==null||
     !equal(except(old,['status','startedAt','completedAt','exitCode','signal','logRef','task']),except(next,['status','startedAt','completedAt','exitCode','signal','logRef','task']))||
     !['startedAt','completedAt','exitCode','signal','logRef'].every(key=>known(old,next,key))||
     next.status==='queued'&&old.status!=='queued')return false;
  if(old.task!==undefined){
   if(!next.task||!equal(except(old.task,['status']),except(next.task,['status']))||
      !['queued','running'].includes(old.task.status)&&!equal(old.task,next.task))return false;
  }
 }
 return true;
}
/** Select only an unambiguous forward observation of the same frozen run.
 * Exact terminal attempts cannot change, disappear or reorder. Ambiguous
 * nonterminal changes, truncation, source/config changes and retry rewrites hold. */
function selectRecordedExecution(left,right){
 parsePipelineExecution(left);parsePipelineExecution(right);
 if(equal(left,right))return left;
 const rightFollows=forward(left,right),leftFollows=forward(right,left);
 return rightFollows===leftFollows?null:rightFollows?right:left;
}
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const closed=(value,keys)=>value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join(',')===[...keys].sort().join(',');
const digest=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
function source(value){
 if(closed(value,['path','sha256'])&&typeof value.path==='string'&&value.path.length>=1&&value.path.length<=4096&&digest(value.sha256))return;
 if(closed(value,['kind','sha256'])&&value.kind==='canonical-kv-run'&&digest(value.sha256))return;
 throw Error('Exact recorded execution provenance required');
}
function observations(record){
 const value=record.provenance;
 if(value?.kind!==schema.properties.kind.const){source(value);return [{executionSha256:hash(record.execution),provenance:value}];}
 if(!closed(value,schema.required)||value.selectedExecutionSha256!==hash(record.execution)||!Array.isArray(value.versions)||!value.versions.length||value.versions.length>schema.properties.versions.maxItems)throw Error('Retained execution version binding differs');
 for(const row of value.versions){if(!closed(row,['executionSha256','provenance'])||!digest(row.executionSha256))throw Error('Invalid recorded execution version');source(row.provenance);}
 if(!value.versions.some(row=>row.executionSha256===value.selectedExecutionSha256))throw Error('Selected execution observation unavailable');
 return value.versions;
}
function mergeRecordedExecutions(left,right){
 const execution=selectRecordedExecution(left.execution,right.execution);if(!execution)return null;
 const versions=[...new Map([...observations(left),...observations(right)].map(row=>[JSON.stringify(ordered(row)),row])).values()];
 if(versions.length>schema.properties.versions.maxItems)throw Error('Recorded execution version limit exceeded');
 return {execution,provenance:{kind:schema.properties.kind.const,selectedExecutionSha256:hash(execution),versions}};
}
module.exports={selectRecordedExecution,mergeRecordedExecutions};
