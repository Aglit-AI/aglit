'use strict';
// Internal archive projection only. No queue, gate, source intent or live run is
// imported by these methods. The parent fetches one canonical page outside the
// service's serialized mutation lock, then commits against its exact cursor.
const path=require('node:path'),crypto=require('node:crypto');
const {readLegacyPipelineEvidence}=require('./legacy-pipeline-evidence.cjs');
const hash=value=>crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const copy=value=>JSON.parse(JSON.stringify(value));
function createLegacyHistoryArchive({stateRoot,getState,read,atomic,persistEvidence,saveRun,runPath,attemptDirectory,historyIndex,commitState}){
 function context(repositoryId,runnerId='agle'){
  const state=getState(),receipt=(runnerId==='eglit'?state.legacyCompanionAdoptions:state.legacyAdoptions)?.[repositoryId],repository=state.repositories[repositoryId];
  if(!receipt||!repository)throw Error('Committed original adoption required for history paging');
  const directory=path.join(stateRoot,'legacy-adoptions',receipt.planSha256);
  const original=readLegacyPipelineEvidence({directory,planSha256:receipt.planSha256,snapshotSha256:receipt.snapshotSha256,configurationSha256:receipt.configurationSha256,readRecord:file=>read(file,null)});
  if((original.snapshot.runnerId||'agle')!==runnerId)throw Error('Original archive runner binding differs');
  if(!original.configuration||original.configuration.branch!=='master'||!Array.isArray(original.configuration.targets))throw Error('Committed original configuration unavailable; preserve legacy state');
  const configurationTargets=original.configuration.targets;
  if(configurationTargets.length!==original.snapshot.targets.length||configurationTargets.some(target=>!original.snapshot.targets.some(value=>value.id===target.id&&value.package===target.package)))throw Error('Archived target configuration differs');
  const progress=state.legacyHistoryArchives?.[receipt.planSha256]||{
   version:1,adoptionPlanSha256:receipt.planSha256,targets:Object.fromEntries(original.snapshot.targets.map(target=>{
    const prefix='pipeline-run-index:'+runnerId+':'+target.id+':';
    const values=original.remoteEvidence.archiveReferences?.filter(value=>value.kind==='canonical-history'&&value.targetId===target.id&&value.packagePath===target.package&&value.prefix===prefix)||[];
    if(values.length!==1||typeof values[0].complete!=='boolean')throw Error('Original canonical history enumeration evidence unavailable');
    const value=values[0];
    if(value.complete&&value.cursor||!value.complete&&value.cursor!==undefined&&(typeof value.cursor!=='string'||!value.cursor||value.cursor.length>4096))throw Error('Original archive cursor differs');
    // Re-enumerate once from the beginning: initially bounded projections may
    // lack logs even when their initial key enumeration was complete.
    return [target.id,{complete:false,cursor:null,pages:0}];
   }))};
  if(progress.version!==1||progress.adoptionPlanSha256!==receipt.planSha256||Object.keys(progress.targets).length!==original.snapshot.targets.length)throw Error('Committed archive progress differs');
  for(const target of Object.values(progress.targets))if(target.lastPageSha256)historyIndex.commitPlan(target.lastPageSha256);
  return {state,receipt,repository,original,runnerId,progress};
 }
 function requestFor(value){
  const repositoryId=value.repository.id;
  for(const target of value.original.snapshot.targets){
   const progress=value.progress.targets[target.id];
   if(!progress||typeof progress.complete!=='boolean')throw Error('Original archive target progress unavailable');
   if(progress.complete)continue;
   const request={version:1,repositoryId,runnerId:value.runnerId,adoptionPlanSha256:value.receipt.planSha256,targetId:target.id,startCursor:progress.cursor,progressSha256:hash(value.progress)};
   return {...request,requestSha256:hash(request),configuration:copy(value.original.configuration)};
  }
  return null;
 }
 function request(repositoryId){
  const primary=requestFor(context(repositoryId));if(primary)return primary;
  return getState().legacyCompanionAdoptions?.[repositoryId]?requestFor(context(repositoryId,'eglit')):null;
 }
 function append(input){
  if(!input||Object.keys(input).sort().join(',')!=='remoteEvidence,request')throw Error('Exact internal archive append required');
  const current=request(input.request?.repositoryId);
  if(!current||JSON.stringify(current)!==JSON.stringify(input.request))throw Error('Archive cursor or adoption changed; refetch the canonical page');
  const value=context(current.repositoryId,current.runnerId),evidence=input.remoteEvidence;
  const target=value.original.snapshot.targets.find(target=>target.id===current.targetId);
  const enumeration=evidence?.archiveReferences?.filter(row=>row.kind==='canonical-history');
  if(enumeration?.length!==1)throw Error('One bound canonical archive page required');
  const page=enumeration[0],prefix='pipeline-run-index:'+value.runnerId+':'+target.id+':';
  if(page.targetId!==target.id||page.packagePath!==target.package||page.prefix!==prefix||page.startCursor!==current.startCursor||typeof page.complete!=='boolean'||
    !Number.isSafeInteger(page.listed)||page.listed<0||page.listed>100||page.complete&&page.cursor||
    !page.complete&&(typeof page.cursor!=='string'||!page.cursor||page.cursor===current.startCursor||page.cursor.length>4096))throw Error('Canonical archive page cursor binding differs');
  for(const row of evidence.runs||[])if(row.runnerId!==value.runnerId||row.targetId!==target.id)throw Error('Archive run escaped original target');
  for(const row of evidence.logs||[])if(row.runnerId!==value.runnerId||row.targetId!==target.id)throw Error('Archive log escaped original target');
  for(const row of evidence.archiveReferences||[])if(row.targetId!==target.id||row.packagePath!==target.package)throw Error('Archive reference escaped original target');
  // A completed cursor proves enumeration only when every listed index and
  // its run packet (or explicit unavailable record) survive the transfer.
  const indexes=(evidence.archiveReferences||[]).filter(row=>row.kind==='canonical-history-index');
  if(indexes.length!==page.listed||new Set(indexes.map(row=>row.key)).size!==indexes.length)throw Error('Canonical archive page lost or duplicated an index');
  const packets=new Map();
  for(const packet of evidence.runs||[]){
   const id=packet.execution?.run?.id;
   if(typeof id!=='string'||packets.has(id))throw Error('Canonical archive page run identity differs');
   packets.set(id,packet);
  }
  for(const index of indexes){
   if(typeof index.key!=='string'||!index.key.startsWith(prefix)||typeof index.available!=='boolean')throw Error('Canonical archive index provenance differs');
   if(!index.available)continue;
   const id=index.record?.runId,packet=packets.get(id);
   const missing=(evidence.archiveReferences||[]).filter(row=>row.kind==='canonical-run'&&row.runId===id&&row.available===false);
   if(packet?missing.length!==0:missing.length!==1)throw Error('Canonical archive index has no exact run or unavailable receipt');
   if(packet&&(packet.execution.run.sourceCommit!==index.record.sourceCommit||packet.execution.run.createdAt!==index.record.createdAt))throw Error('Canonical archive index and run differ');
   if(!packet&&JSON.stringify(missing[0].index)!==JSON.stringify(index.record))throw Error('Unavailable canonical run lost its original index');
  }
  const {buildLegacyPipelineAdoptionPlan}=require('./legacy-pipeline-adoption.cjs');
  const plan=buildLegacyPipelineAdoptionPlan({snapshot:value.original.snapshot,pipelines:value.original.definitions,repository:copy(value.repository),remoteEvidence:evidence,archivePageTargetId:target.id});
  if(!plan.ready)throw Error('Original archive page has conflicting or incomplete native bindings');
  const projected=plan.pipelines.flatMap(part=>part.runs);
  if(projected.length!==packets.size||projected.some(run=>!packets.has(run.id)))throw Error('Canonical archive run was not projected into pipeline history');
  const pageSha256=hash({version:1,requestSha256:current.requestSha256,remoteEvidenceSha256:plan.remoteEvidenceSha256});
  const directory=path.join(stateRoot,'legacy-history-pages',pageSha256);
  // Retain actual packet/index/log provenance before publishing any occurrence.
  persistEvidence(directory,{plan,snapshot:value.original.snapshot,remoteEvidence:evidence,definitions:value.original.definitions,configuration:value.original.configuration,configurationText:value.original.configurationText});
  atomic(path.join(directory,'page.json'),{version:1,pageSha256,request:current,planSha256:plan.sha256,complete:page.complete,nextCursor:page.cursor||null});
  const next=copy(value.state),logs=new Map(plan.verifiedLogs.map(item=>[item.packet.runId+':'+item.packet.stepAttemptId,item.packet]));
  let imported=0,enriched=0;
  for(const part of plan.pipelines){
   const pipeline=next.pipelines[part.pipelineId];if(!pipeline)throw Error('Original history pipeline must remain visible');
   for(const run of part.runs.filter(run=>run.legacyDefinition?.run?.pipelineId===value.runnerId+':'+target.id)){
    const previous=read(runPath(pipeline.id,run.id),null);
    if(previous){
     if(previous.imported!==true||previous.historicalOnly!==true||previous.sourceCommit!==run.sourceCommit||previous.configRevision!==run.configRevision||JSON.stringify(previous.legacyDefinition)!==JSON.stringify(run.legacyDefinition))throw Error('Existing occurrence conflicts with original history; never overwrite live work');
    }
    // Only immutable, already historical occurrences can be repaired. Native
    // execution versions still have to match exactly above; this is log
    // enrichment, never an inferred outcome or a live execution transition.
    let changed=!previous;
    for(const command of run.commands)for(const attempt of command.attempts){
     const log=logs.get(run.id+':'+attempt.id),file=path.join(attemptDirectory(run,attempt),'log.json');
     const old=previous?read(file,null):null;
     const oldAttempt=previous?.commands.find(item=>item.id===command.id)?.attempts.find(item=>item.id===attempt.id);
     if(old&&log){
      const bySequence=new Map(log.chunks.map(chunk=>[chunk.sequence,chunk]));
      for(const chunk of old.chunks){const observed=bySequence.get(chunk.sequence);if(observed&&JSON.stringify(observed)!==JSON.stringify(chunk))throw Error('Original historical log bytes conflict');}
      if(old.complete&&!old.truncated&&log.complete&&JSON.stringify(old.chunks)!==JSON.stringify(log.chunks))throw Error('Completed original historical log changed');
     }
     const retains=old&&log&&old.chunks.every(chunk=>log.chunks.some(next=>JSON.stringify(next)===JSON.stringify(chunk)));
     const improves=log&&(!old||retains&&(!old.complete&&log.complete||!old.complete&&log.chunks.length>old.chunks.length||old.truncated&&!log.truncated&&log.complete));
     if(improves){atomic(file,{chunks:log.chunks,complete:log.complete,truncated:log.truncated});changed=true;}
     else if(oldAttempt){Object.assign(attempt,copy(oldAttempt));}
     // Truncated storage can prove command closure while remaining incomplete
     // history. These are separate facts and must not be conflated.
     if(attempt.legacyLogs?.truncated)run.legacyHistoryComplete=false;
    }
    for(const command of run.commands)command.status=command.attempts.at(-1)?.status||'skipped';
    run.legacyHistoryComplete=!run.legacyDefinition.attemptsTruncated&&Boolean(run.legacyDefinition.run.completedAt)&&['succeeded','blocked','cancelled','superseded'].includes(run.nativeRecordedStatus)&&run.commands.every(command=>command.attempts.every(attempt=>attempt.closureConfirmed&&attempt.legacyLogs?.available&&attempt.legacyLogs.complete&&!attempt.legacyLogs.truncated));
    if(run.legacyHistoryComplete)run.status=run.nativeRecordedStatus==='blocked'?'failed':run.nativeRecordedStatus==='cancelled'?'interrupted':run.nativeRecordedStatus;
    if(run.status==='succeeded'&&run.commands.some(command=>command.status!=='succeeded')){run.status='interrupted';run.legacyHistoryComplete=false;}
    if(previous&&(previous.legacyHistoryComplete!==run.legacyHistoryComplete||previous.status!==run.status))changed=true;
    if(changed){saveRun(run,pageSha256);if(previous)enriched++;else imported++;}

   }
  }
  next.legacyHistoryArchives||={};
  const progress=copy(value.progress);progress.targets[target.id]={complete:page.complete,cursor:page.cursor||null,pages:progress.targets[target.id].pages+1,lastPageSha256:pageSha256,importedRuns:(progress.targets[target.id].importedRuns||0)+imported,enrichedRuns:(progress.targets[target.id].enrichedRuns||0)+enriched};
  progress.enumerationComplete=Object.values(progress.targets).every(target=>target.complete);
  next.legacyHistoryArchives[value.receipt.planSha256]=progress;
  for(const id of value.receipt.pipelineIds){const pipeline=next.pipelines[id];if(pipeline?.migration){const prefix=value.runnerId==='eglit'?'companionHistory':'history';pipeline.migration[prefix+'EnumerationComplete']=progress.enumerationComplete;pipeline.migration[prefix+'ArchiveComplete']=false;pipeline.migration[prefix+'ArchiveHold']='Full history projection, log visibility and sole-authority finalization still require verification';}}
  commitState(next);historyIndex.commitPlan(pageSha256);
  return {pageSha256,importedRuns:imported,enrichedRuns:enriched,enumerationComplete:progress.enumerationComplete};
 }
 return {request,append};
}
module.exports={createLegacyHistoryArchive};
