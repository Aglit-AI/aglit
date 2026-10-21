'use strict';
// Internal original Eglit companion import. It augments the held Agle catalog;
// it cannot replace its Mac gates, source observations, queues or live owners.
const path=require('node:path'),crypto=require('node:crypto');
const {buildLegacyPipelineAdoptionPlan}=require('./legacy-pipeline-adoption.cjs');
const copy=value=>JSON.parse(JSON.stringify(value));
const hash=value=>crypto.createHash('sha256').update(typeof value==='string'?value:JSON.stringify(value)).digest('hex');
function createLegacyCompanionAdoption(deps){
 async function apply(input){
  const allowed=['repositoryId','owner','certificateSha256','configurationSha256','configurationText','configuration','snapshot','remoteEvidence'];
  if(!input||Object.keys(input).length!==allowed.length||Object.keys(input).some(key=>!allowed.includes(key)))throw Error('Exact internal original companion import required');
  const proof=await deps.verify(input);
  if(proof?.verified!==true||proof.certificateSha256!==input.certificateSha256||proof.nativeSnapshotSha256!==input.snapshot?.sha256||proof.configurationSha256!==input.configurationSha256||!['deviceId','hostBinding','vmId','runtimeSid','publicKeyFingerprint','enrollmentSha256'].every(key=>proof.owner?.[key]===input.owner?.[key]))throw Error('Protected physical certificate must bind original snapshot and configuration');
  if(typeof input.configurationText!=='string'||Buffer.byteLength(input.configurationText)>1048576||hash(input.configurationText)!==input.configurationSha256||JSON.stringify(JSON.parse(input.configurationText))!==JSON.stringify(input.configuration))throw Error('Exact original companion configuration bytes required');
  if(input.snapshot?.runnerId!=='eglit'||input.snapshot.sourceDeviceId!=='ecc0ab8810cb1ebf'||input.configuration.report?.runner!=='eglit'||input.configuration.targets?.length!==1||input.configuration.targets[0].id!=='desktop-app-win'||input.configuration.targets[0].package!=='packages/desktop-app')throw Error('Only original Eglit Desktop Windows companion can be adopted');
  const state=deps.getState(),repository=state.repositories[input.repositoryId],original=state.legacyAdoptions?.[input.repositoryId];
  if(!repository||!original||!repository.admissionHold||repository.pipelineIds.some(id=>state.pipelines[id]?.activeRunId))throw Error('Held original Agle adoption without active generalized owners required');
  const candidates=repository.pipelineIds.map(id=>state.pipelines[id]).filter(value=>value?.packagePath==='packages/desktop-app');
  if(candidates.length!==1)throw Error('One registered Desktop package pipeline required');
  const pipeline=candidates[0],gateStages={},available=new Set(['build',...input.configuration.targets[0].stages]);
  const nodes=pipeline.nodes.filter(node=>node.branch==='windows');
  if(!nodes.length)throw Error('Original Desktop Windows branch is unavailable');
  for(const node of nodes){const stage=node.command==='pipeline:install'?'build':node.workflow?node.key.split('/').at(-1):node.stageId;if(available.has(stage))gateStages[node.key]=stage;}
  const definitions=deps.definitions(repository.id,{[pipeline.id]:[{targetId:'desktop-app-win',branch:'windows',gateStages}]});
  const plan=buildLegacyPipelineAdoptionPlan({snapshot:input.snapshot,pipelines:definitions,repository:copy(repository),remoteEvidence:input.remoteEvidence});
  if(!plan.ready||plan.pipelines.length!==1)throw Error('Original companion evidence is conflicting or incomplete');
  const existing=state.legacyCompanionAdoptions?.[repository.id];
  if(existing){if(existing.planSha256!==plan.sha256||existing.certificateSha256!==proof.certificateSha256)throw Error('Original companion was already adopted from a different certificate');return copy(existing);}
  const directory=path.join(deps.stateRoot,'legacy-adoptions',plan.sha256);
  deps.persistEvidence(directory,{plan,snapshot:input.snapshot,remoteEvidence:input.remoteEvidence,definitions,configuration:input.configuration,configurationText:input.configurationText});
  const part=plan.pipelines[0],logs=new Map(plan.verifiedLogs.map(value=>[value.packet.runId+':'+value.packet.stepAttemptId,value.packet]));
  for(const run of part.runs){
   const previous=deps.read(deps.runPath(pipeline.id,run.id),null);
   if(previous&&JSON.stringify(previous)!==JSON.stringify(run))throw Error('Original companion history conflicts with an existing occurrence');
   deps.saveRun(run,plan.sha256);
   for(const command of run.commands)for(const attempt of command.attempts){const log=logs.get(run.id+':'+attempt.id);if(log)deps.atomic(path.join(deps.attemptDirectory(run,attempt),'log.json'),{chunks:log.chunks,complete:log.complete,truncated:log.truncated});}
  }
  const next=copy(state),target=next.pipelines[pipeline.id];
  // The planner includes manually paused unmapped nodes. Only this bound branch
  // belongs to the companion; applying the whole map would reset Mac gates.
  for(const node of nodes)target.gates[node.key]=part.gates[node.key];
  target.runIds=[...new Set([...part.runs].sort((a,b)=>Date.parse(b.createdAt)-Date.parse(a.createdAt)).map(run=>run.id).concat(target.runIds))].slice(0,1000);
  target.legacyCompanionAdoption={planSha256:plan.sha256,certificateSha256:proof.certificateSha256,evidenceDirectory:directory,serialSourceObservations:copy(part.serialSourceObservations),gateEvidence:copy(part.gateEvidence),archiveReferences:copy(part.archiveReferences)};
  target.migration||={};target.migration.companionHistoryArchiveComplete=false;target.migration.companionGateHolds=copy(part.gateHolds.filter(hold=>nodes.some(node=>node.key===hold.nodeKey)));
  const receipt={version:1,repositoryId:repository.id,runnerId:'eglit',owner:copy(proof.owner),certificateSha256:proof.certificateSha256,planSha256:plan.sha256,snapshotSha256:input.snapshot.sha256,remoteEvidenceSha256:plan.remoteEvidenceSha256,configurationSha256:input.configurationSha256,gateEvidenceSha256:hash(plan.remoteGateEvidence.map(value=>({key:value.key,rawSha256:value.rawSha256})).sort((a,b)=>a.key.localeCompare(b.key))),pipelineIds:[pipeline.id],committedAt:new Date().toISOString()};
  next.legacyCompanionAdoptions||={};next.legacyCompanionAdoptions[repository.id]=receipt;
  deps.commitState(next);deps.historyIndex.commitPlan(plan.sha256);return copy(receipt);
 }
 return {apply};
}
module.exports={createLegacyCompanionAdoption};
