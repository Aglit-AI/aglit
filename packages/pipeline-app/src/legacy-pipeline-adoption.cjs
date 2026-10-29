'use strict';
// Pure planning only. A durable service must independently fence custody and
// atomically commit this entire plan before issuing a migration certificate.
const {createHash} = require('node:crypto');
const {compilePipelineConfig} = require('./pipeline-config.cjs');
const {repositoryIdentity} = require('./device-pipeline-repository.cjs');
const {parsePipelineRunPacket,parsePipelineLogPacket,parsePackageCdGate,packageCdGateKey} = require('./package-cd-report.cjs');
const {mergeRecordedExecutions}=require('./legacy-pipeline-execution-version.cjs');
const hash = value => createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');
const copy = value => JSON.parse(JSON.stringify(value));
const sha = /^[a-f0-9]{40}$/, digest = /^[a-f0-9]{64}$/;
function buildLegacyPipelineAdoptionPlan({snapshot,pipelines,repository,remoteEvidence,archivePageTargetId}) {
 if (!snapshot || snapshot.version !== 1 || !digest.test(snapshot.sha256 || '') || !Array.isArray(snapshot.targets) || !Array.isArray(snapshot.executions) || !Array.isArray(snapshot.files) || !Array.isArray(snapshot.blockers)) throw Error('Native snapshot required');
 const {sha256:snapshotSha256,...snapshotBody} = snapshot;
 if (hash(snapshotBody) !== snapshotSha256) throw Error('Native snapshot digest differs');
 const runnerId=snapshot.runnerId??'agle',reportKey='package-cd:'+runnerId;
 if(runnerId==='eglit'&&snapshot.kind!=='aglit-original-windows-pipeline-snapshot-v1')throw Error('Original serial Windows snapshot required');
 if(!['agle','eglit'].includes(runnerId)||runnerId==='agle'&&snapshot.sourceDeviceId!==undefined&&snapshot.sourceDeviceId!=='6274c588cc041450'||
   runnerId==='eglit'&&(snapshot.sourceDeviceId!=='ecc0ab8810cb1ebf'||snapshot.targets.length!==1||snapshot.targets[0].id!=='desktop-app-win'||snapshot.targets[0].package!=='packages/desktop-app'))throw Error('Original native snapshot source differs');
 if (!repository || typeof repository.id !== 'string' || repository.branch !== 'master' || repositoryIdentity(repository.repositoryUrl) !== 'github.com/aglit-ai/monorepo') throw Error('Original repository binding required');
 if (!Array.isArray(pipelines) || pipelines.length < 1 || pipelines.length > 32 || !remoteEvidence || !Array.isArray(remoteEvidence.gates)) throw Error('Bounded explicit native adoption inputs required');
 for (const key of Object.keys(remoteEvidence)) if (!['gates','runs','logs','archiveReferences'].includes(key)) throw Error('Unknown remote evidence field');
 const runs = remoteEvidence.runs || [], logs = remoteEvidence.logs || [], archives = remoteEvidence.archiveReferences || [];
 if (remoteEvidence.gates.length > 512 || runs.length > 1000 || logs.length > 4096 || archives.length > 8000 || Buffer.byteLength(JSON.stringify({snapshot,remoteEvidence,pipelines})) > 64*1024*1024) throw Error('Adoption evidence limit exceeded');
 if(archivePageTargetId!==undefined&&(!snapshot.targets.some(target=>target.id===archivePageTargetId)||runs.some(value=>value.targetId!==archivePageTargetId)||logs.some(value=>value.targetId!==archivePageTargetId)))throw Error('History page must stay within one original target');
 const pageRunIds=archivePageTargetId===undefined?null:new Set(runs.map(value=>value.execution?.run?.id));
 const blockers = copy(snapshot.blockers), targetBindings = new Map(), ids = new Set();
 const packets = new Map(), logPackets = new Map(), remoteGateEvidence = [], gateByKey = new Map();
 function packet(value, provenance) {
  const parsed = parsePipelineRunPacket(typeof value === 'string' ? value : JSON.stringify(value));
  if (parsed.runnerId !== runnerId || !snapshot.targets.some(target => target.id === parsed.targetId)) throw Error('Remote run escaped original targets');
  const key = parsed.execution.run.id, existing = packets.get(key);
  if (existing) {
   const selected=mergeRecordedExecutions(existing,{execution:parsed.execution,provenance});
   if(!selected){blockers.push({kind:'execution-versions',targetId:parsed.targetId,runId:key});return;}
   packets.set(key,{targetId:parsed.targetId,...selected});
   return;
  }
  packets.set(key,{targetId:parsed.targetId,execution:parsed.execution,provenance});
 }
 for (const item of snapshot.executions) {
  if(pageRunIds&&!pageRunIds.has(item.execution?.run?.id))continue;
  const execution = item.execution, parts = execution?.run?.pipelineId?.split(':');
  const times = [execution?.run?.createdAt,execution?.run?.startedAt,execution?.run?.completedAt,...(execution?.attempts || []).flatMap(attempt => [attempt.startedAt,attempt.completedAt])].filter(Boolean);
  packet({version:1,runnerId:parts?.[0],targetId:parts?.[1],execution,updatedAt:times.sort((a,b) => Date.parse(a)-Date.parse(b)).at(-1)},copy(item.provenance));
 }
 for (const value of runs) packet(value,{kind:'canonical-kv-run',sha256:hash(value)});
 for (const value of logs) {
  const parsed = parsePipelineLogPacket(typeof value === 'string' ? value : JSON.stringify(value));
  if (parsed.runnerId !== runnerId) throw Error('Remote log escaped original device');
  const key = parsed.runId+':'+parsed.stepAttemptId;
  if (logPackets.has(key) && JSON.stringify(logPackets.get(key)) !== JSON.stringify(parsed)) throw Error('Conflicting native log evidence');
  logPackets.set(key,parsed);
 }
 for (const entry of remoteEvidence.gates) {
  if (!entry || Object.keys(entry).some(key => !['reportKey','targetId','stage','value'].includes(key)) || entry.reportKey !== reportKey || !snapshot.targets.some(target => target.id === entry.targetId) || !(entry.value === null || typeof entry.value === 'string')) throw Error('Explicit authoritative native gate required');
  const key = packageCdGateKey(entry.reportKey,entry.targetId,entry.stage), value = parsePackageCdGate(entry.value);
  if (gateByKey.has(key)) throw Error('Duplicate native gate evidence');
  const evidence = {key,targetId:entry.targetId,stage:entry.stage,value,rawSha256:hash(entry.value === null ? 'null' : entry.value)};
  gateByKey.set(key,evidence);remoteGateEvidence.push(evidence);
 }
 const prepared = pipelines.map(pipeline => {
  if (!pipeline || ids.has(pipeline.id) || typeof pipeline.id !== 'string' || pipeline.repositoryId !== repository.id || pipeline.repositoryUrl && repositoryIdentity(pipeline.repositoryUrl) !== repositoryIdentity(repository.repositoryUrl) || !sha.test(pipeline.sourceCommit || '') || !digest.test(pipeline.configRevision || '')) throw Error('Discovered pipeline repository binding differs');
  ids.add(pipeline.id);
  const plan = compilePipelineConfig(pipeline.config);
  if (JSON.stringify(plan.nodes) !== JSON.stringify(pipeline.nodes) || !Array.isArray(pipeline.legacyTargets) || !pipeline.legacyTargets.length || pipeline.legacyTargets.length > 16) throw Error('Exact graph and explicit legacy target bindings required');
  for (const binding of pipeline.legacyTargets) {
   const target = snapshot.targets.find(item => item.id === binding.targetId);
   const currentBranch=plan.nodes.some(node=>node.branch===binding?.branch);
   const historicalOnly=binding?.historicalOnly===true&&runnerId==='agle'&&binding.targetId==='host-mac'&&target?.package==='packages/host-app'&&binding.branch==='mac'&&!currentBranch&&(!binding.gateStages||!Object.keys(binding.gateStages).length);
   if (!binding || Object.keys(binding).some(key => !['targetId','branch','gateStages','historicalOnly'].includes(key)) || !target || target.package !== pipeline.packagePath || targetBindings.has(binding.targetId) || typeof binding.branch !== 'string' || (binding.historicalOnly!==undefined?!historicalOnly:!currentBranch)) throw Error('Exact original package/branch binding required');
   targetBindings.set(binding.targetId,{pipeline,binding});
  }
  return {pipelineId:pipeline.id,configRevision:pipeline.configRevision,sourceCommit:pipeline.sourceCommit,runs:[],gates:Object.fromEntries(plan.nodes.map(node => [node.key,false])),gateEvidence:[],gateHolds:[],sourceQueue:[],serialSourceObservations:[],archiveReferences:[],blockers:[]};
 });
 for (const target of snapshot.targets) if (!targetBindings.has(target.id)) blockers.push({kind:'unmapped-native-target',targetId:target.id});
 for (const pipeline of pipelines) {
  const output = prepared.find(item => item.pipelineId === pipeline.id), bindings = pipeline.legacyTargets;
  const owner = pipeline.packagePath.slice('packages/'.length), ownerRow = runnerId==='agle'?snapshot.dispatch.owners.find(row => row.owner === owner):undefined;
  if(runnerId==='eglit'){
   // The original Windows controller was a finite serial task. Its target state
   // is an observation, not evidence of a nonexistent Darwin queue or backoff.
   for(const file of snapshot.files.filter(file=>file.value?.package===pipeline.packagePath)){
    const native=file.value;
    if(!sha.test(native.sha||'')||!pipeline.legacyTargets.some(binding=>binding.targetId===native.id))throw Error('Original serial target source differs');
    output.serialSourceObservations.push({kind:'original-windows-serial-source',targetId:native.id,sourceCommit:native.sha,
     ...(typeof native.phase==='string'?{phase:native.phase}:{}),
     ...(native.execution?.run?{runId:native.execution.run.id,nativeRecordedStatus:native.execution.run.status}:{}),
     provenance:{path:file.path,sha256:file.sha256}});
   }
  }
  if (ownerRow) {
   const observation = id => id === null ? null : snapshot.dispatch.observations.find(row => row.id === id && row.owner === owner);
   output.sourceQueue.push({owner,observed:copy(observation(ownerRow.observed_id)),pending:copy(observation(ownerRow.pending_id)),notBefore:ownerRow.not_before});
  }
  for (const binding of bindings) {
   const candidates = [...packets.values()].filter(item => item.targetId === binding.targetId);
   for (const item of candidates) {
    const execution = item.execution, run = execution.run;
    const reference = {kind:'native-execution',targetId:binding.targetId,pipelineId:run.pipelineId,runId:run.id,sourceCommit:run.sourceCommit,status:run.status,provenance:item.provenance};
    output.archiveReferences.push(reference);
    const nativeTerminal=['succeeded','blocked','cancelled','superseded'].includes(run.status);
    reference.outcomeAvailable=nativeTerminal&&Boolean(run.completedAt);
    if(!reference.outcomeAvailable)reference.reason='Historical native outcome remains unresolved; imported history cannot execute';
    const attemptsComplete=!execution.attemptsTruncated&&execution.attempts.every(attempt=>['succeeded','blocked','cancelled'].includes(attempt.status)&&attempt.startedAt&&attempt.completedAt);
    if(!attemptsComplete){reference.outcomeAvailable=false;reference.reason='Historical command evidence is incomplete; original recorded state is preserved';}
    const definitionCommand = step => ({id:step.id,...(step.name?{name:step.name}:{}),...(step.script?{command:step.script}:{agent:step.agent})});
    const historicalStages = execution.stages ? execution.stages.map(stage => ({...definitionCommand(stage.command),name:stage.name,
     ...(stage.url?{url:stage.url}:{}),...(stage.text?{text:stage.text}:{}),...(stage.workflows.length?{workflows:stage.workflows.map(definitionCommand)}:{})})) : [];
    if (!execution.stages) for (const step of execution.steps) {
     if (step.script) historicalStages.push(definitionCommand(step));
     else if (historicalStages.length) (historicalStages.at(-1).workflows ||= []).push(definitionCommand(step));
     else historicalStages.push(definitionCommand(step));
    }
    const historicalConfig = {version:1,name:pipeline.name,cache:copy(pipeline.config.cache),stages:historicalStages};
    const historicalPlan = compilePipelineConfig(historicalConfig), mapping = new Map();
    for (const step of execution.steps) {
     const matched = historicalPlan.nodes.filter(node => node.key === step.id && node.command === step.script && node.agent === step.agent);
     if (matched.length !== 1) throw Error('Recorded historical step differs from its own compiled definition');
     mapping.set(step.id,matched[0]);
    }
    if (mapping.size !== historicalPlan.nodes.length) throw Error('Recorded historical stage plan differs from its flat step list');
    let completeLogs = true;
    const commands = historicalPlan.nodes.map(node => {
     const attempts = execution.attempts.filter(attempt => attempt.stepId === node.key).map(attempt => {
      const log = logPackets.get(run.id+':'+attempt.id), logRef = {pipelineId:run.pipelineId,runId:run.id,attemptId:attempt.id,targetId:binding.targetId};
      if (log && (log.targetId !== binding.targetId || log.sourceCommit !== run.sourceCommit || attempt.logRef !== attempt.id)) throw Error('Native command log binding differs');
      const closed = Boolean(log?.complete&&attempt.completedAt&&['succeeded','blocked','cancelled'].includes(attempt.status));
      const status=closed?(attempt.status==='succeeded'?'succeeded':attempt.status==='cancelled'?'interrupted':'failed'):'interrupted';
      if (!closed || log.truncated) completeLogs = false;
      return {id:attempt.id,kind:attempt.task?'agent':'command',status,nativeRecordedStatus:attempt.status,historicalOnly:true,...(attempt.startedAt?{startedAt:attempt.startedAt}:{}),...(attempt.completedAt?{completedAt:attempt.completedAt}:{}),closureConfirmed:closed,legacyLogs:{available:Boolean(log),complete:log?.complete===true,truncated:log?.truncated===true},
       ...(attempt.exitCode !== null?{exitCode:attempt.exitCode}:{}),...(attempt.signal !== null?{signal:attempt.signal}:{}),...(attempt.task?{task:copy(attempt.task)}:{}),legacyLog:logRef,...(log?{legacyLogEvidence:{sha256:hash(log),complete:log.complete,truncated:log.truncated}}:{})};
     });
     return {id:node.key,key:node.key,status:attempts.at(-1)?.status || 'skipped',...(attempts.length?{}:{reason:'Unattempted in the authoritative legacy run'}),attempts};
    });
    if (!completeLogs) { reference.logsAvailable=false;reference.reason='Historical logs are partial or unavailable; original evidence is retained without replay'; }
    const historicalRevision = hash({sourceCommit:run.sourceCommit,steps:execution.steps,stages:execution.stages??null,sourceConfig:execution.config??null});
    const imported = {id:run.id,pipelineId:pipeline.id,repositoryId:repository.id,sourceCommit:run.sourceCommit,configRevision:historicalRevision,
     config:historicalConfig,nodes:copy(historicalPlan.nodes),packagePath:pipeline.packagePath,status:reference.outcomeAvailable&&attemptsComplete&&completeLogs?(run.status==='blocked'?'failed':run.status==='cancelled'?'interrupted':run.status):'interrupted',nativeRecordedStatus:run.status,historicalOnly:true,legacyHistoryComplete:attemptsComplete&&completeLogs,
     createdAt:run.createdAt,...(run.startedAt?{startedAt:run.startedAt}:{}),...(run.completedAt?{completedAt:run.completedAt}:{}),imported:true,commands,
     legacyDefinition:copy(execution),legacyProvenance:item.provenance,legacyBranch:binding.branch};
    if(run.status==='succeeded'&&commands.some(command=>command.status!=='succeeded')){imported.status='interrupted';reference.outcomeAvailable=false;reference.reason='Recorded native success lacks complete command evidence';}
    output.runs.push(imported);
    reference.logsAvailable=completeLogs;
   }
   if (binding.gateStages !== undefined && (!binding.gateStages || typeof binding.gateStages !== 'object' || Array.isArray(binding.gateStages))) throw Error('Explicit gate stage mapping required');
   for (const [nodeKey,nativeStage] of Object.entries(binding.gateStages || {})) {
    if (!pipeline.nodes.some(node => node.key === nodeKey) || typeof nativeStage !== 'string') throw Error('Native gate mapping escaped current pipeline');
    const evidence = gateByKey.get(packageCdGateKey(reportKey,binding.targetId,nativeStage));
    if (!evidence) { output.gateHolds.push({nodeKey,targetId:binding.targetId,reason:'Authoritative mapped native gate unavailable'});continue; }
    output.gateEvidence.push({...copy(evidence),nodeKey});
   }
  }
  for (const node of pipeline.nodes) {
   const observations = output.gateEvidence.filter(evidence => evidence.nodeKey === node.key);
   if (!observations.length) output.gateHolds.push({nodeKey:node.key,reason:'New or unmapped stage is manually paused pending explicit gate adoption'});
   output.gates[node.key] = observations.length > 0 && observations.every(evidence => evidence.value.enabled) && !output.gateHolds.some(hold => hold.nodeKey === node.key);
  }
  for(const missing of snapshot.unavailableHistoricalStates||[])if(bindings.some(binding=>binding.targetId===missing.targetId))output.archiveReferences.push({kind:'unavailable-native-history',...copy(missing),outcomeAvailable:false,reason:'Original historical state file is unavailable; no outcome was inferred'});
  for (const file of snapshot.files) if (file.value?.package === pipeline.packagePath) output.archiveReferences.push({kind:'native-private-state',path:file.path,sha256:file.sha256,bytes:file.bytes,provenance:file.provenance});
  for (const reference of archives) if (reference.packagePath === pipeline.packagePath) output.archiveReferences.push(copy(reference));
  if (output.runs.length > 1000 || output.archiveReferences.length > 8000) throw Error('Pipeline adoption history limit exceeded');
 }
 const result = {version:1,...(archivePageTargetId?{archivePageTargetId}:{}),runnerId,sourceDeviceId:runnerId==='agle'?'6274c588cc041450':'ecc0ab8810cb1ebf',historyArchiveComplete:false,historyArchiveHold:'Incremental archive completeness and visibility require verification before legacy deletion',snapshotSha256,repositoryId:repository.id,remoteEvidenceSha256:hash(remoteEvidence),remoteGateEvidence,verifiedLogs:[...logPackets.values()].map(log => ({sha256:hash(log),packet:copy(log)})),pipelines:prepared,blockers};
 result.ready = blockers.length === 0 && prepared.every(pipeline => pipeline.blockers.length === 0);
 if (Buffer.byteLength(JSON.stringify(result)) > 64*1024*1024) throw Error('Adoption plan byte limit exceeded');
 result.sha256 = hash(result);
 function freeze(value) { if (value && typeof value === 'object') { for (const child of Object.values(value)) freeze(child);Object.freeze(value); }return value; }
 return freeze(result);
}
module.exports = {buildLegacyPipelineAdoptionPlan};
