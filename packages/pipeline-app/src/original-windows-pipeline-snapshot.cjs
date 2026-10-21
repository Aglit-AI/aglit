'use strict';
// Read while the caller holds the original runner AND any existing recovery
// journal lease. This does not create absent Windows/Darwin journals.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const privateFiles=require('../../../scripts/deploy/pipeline-windows-private.cjs');
const {parsePipelineRunPacket}=require('./package-cd-report.cjs');
const hash=value=>crypto.createHash('sha256').update(typeof value==='string'||Buffer.isBuffer(value)?value:JSON.stringify(value)).digest('hex');
function readOriginalWindowsPipelineSnapshot({configuration,recoveryDatabase}){
 if(process.platform!=='win32'||configuration.targets?.length!==1||configuration.targets[0].id!=='desktop-app-win'||configuration.report?.runner!=='eglit')throw Error('Original serial Windows snapshot scope required');
 const target=configuration.targets[0],file=path.join(configuration.stateDirectory,target.id+'.json'),blockers=[],files=[],executions=[];
 if(!fs.existsSync(file))blockers.push({kind:'original-target-state-unavailable',targetId:target.id});
 else{
  const bytes=privateFiles.heldPrivateBytes(file,1048576),value=JSON.parse(bytes);files.push({path:target.id+'.json',sha256:hash(bytes),bytes:bytes.length,value});
  if(value.id!==target.id||value.package!==target.package)throw Error('Original native target state binding differs');
  if(['building','deploying'].includes(value.phase)||['attention','build-failed'].includes(value.phase)&&value.failureCommandClosed!==true||value.phase==='waiting'&&value.error&&value.failureCommandClosed!==true)blockers.push({kind:'original-native-phase-unclosed',targetId:target.id,phase:value.phase});
  if(!value.execution)blockers.push({kind:'original-native-command-evidence-unavailable',targetId:target.id});
  else{
   const times=[value.execution.run?.createdAt,value.execution.run?.startedAt,value.execution.run?.completedAt,...(value.execution.attempts||[]).flatMap(item=>[item.startedAt,item.completedAt])].filter(Boolean).sort((a,b)=>Date.parse(a)-Date.parse(b));
   const packet=parsePipelineRunPacket(JSON.stringify({version:1,runnerId:'eglit',targetId:target.id,execution:value.execution,updatedAt:times.at(-1)}));
   if(packet.execution.run.sourceCommit!==value.sha)throw Error('Original native execution source binding differs');
   for(const attempt of packet.execution.attempts)if(!['succeeded','blocked','cancelled'].includes(attempt.status)||!attempt.completedAt)blockers.push({kind:'original-native-attempt-unclosed',targetId:target.id,attemptId:attempt.id});
   if(packet.execution.attemptsTruncated)blockers.push({kind:'original-native-attempt-archive-incomplete',targetId:target.id});
   executions.push({execution:packet.execution,provenance:{path:target.id+'.json',sha256:hash(bytes)}});
  }
 }
 let recovery={requests:[],claims:[]};
 if(recoveryDatabase){
  const expected={requests:'request_id target_id request_bytes status reason completed_at resume_digest',claims:'failure_key request_id'};
  const names=recoveryDatabase.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(row=>row.name).join(',');
  if(names!=='claims,requests')throw Error('Original Windows recovery journal schema differs');
  for(const [name,columns] of Object.entries(expected)){
   if(recoveryDatabase.prepare('PRAGMA table_info('+name+')').all().map(row=>row.name).join(' ')!==columns)throw Error('Original Windows recovery columns differ');
   const rows=recoveryDatabase.prepare('SELECT * FROM '+name+' LIMIT 1001').all();if(rows.length>1000)throw Error('Original recovery archive requires bounded continuation');recovery[name]=rows;
  }
  for(const row of recovery.requests)if(row.status==='running'||row.status==='blocked'&&row.reason==='interrupted')blockers.push({kind:'original-recovery-unresolved',targetId:row.target_id,requestId:row.request_id});
 }
 const result={version:1,kind:'aglit-original-windows-pipeline-snapshot-v1',runnerId:'eglit',sourceDeviceId:'ecc0ab8810cb1ebf',targets:[target],files,executions,recovery,recoveryJournalPresent:Boolean(recoveryDatabase),blockers};
 if(Buffer.byteLength(JSON.stringify(result))>4*1024*1024)throw Error('Original Windows snapshot exceeds bound');result.sha256=hash(result);return result;
}
module.exports={readOriginalWindowsPipelineSnapshot};
