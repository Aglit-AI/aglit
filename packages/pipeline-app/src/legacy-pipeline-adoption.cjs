'use strict';
// Pure planning only. A durable service must independently fence custody and
// atomically commit this entire plan before issuing a migration certificate.
const {createHash} = require('node:crypto');
const {compilePipelineConfig} = require('./pipeline-config.cjs');
const {repositoryIdentity} = require('./device-pipeline-service.cjs');
const {parsePipelineRunPacket,parsePipelineLogPacket,parsePackageCdGate,packageCdGateKey} = require('./package-cd-report.cjs');
const hash = value => createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');
const copy = value => JSON.parse(JSON.stringify(value));
const sha = /^[a-f0-9]{40}$/, digest = /^[a-f0-9]{64}$/;
function buildLegacyPipelineAdoptionPlan({snapshot,pipelines,repository,remoteEvidence}) {
 if (!snapshot || snapshot.version !== 1 || !digest.test(snapshot.sha256 || '') || !Array.isArray(snapshot.targets) || !Array.isArray(snapshot.executions) || !Array.isArray(snapshot.files) || !Array.isArray(snapshot.blockers)) throw Error('Native snapshot required');
 const {sha256:snapshotSha256,...snapshotBody} = snapshot;
 if (hash(snapshotBody) !== snapshotSha256) throw Error('Native snapshot digest differs');
 if (!repository || typeof repository.id !== 'string' || repository.branch !== 'master' || repositoryIdentity(repository.repositoryUrl) !== 'github.com/aglit-ai/monorepo') throw Error('Original repository binding required');
 if (!Array.isArray(pipelines) || pipelines.length < 1 || pipelines.length > 32 || !remoteEvidence || !Array.isArray(remoteEvidence.gates)) throw Error('Bounded explicit native adoption inputs required');
 for (const key of Object.keys(remoteEvidence)) if (!['gates','runs','logs','archiveReferences'].includes(key)) throw Error('Unknown remote evidence field');
 const runs = remoteEvidence.runs || [], logs = remoteEvidence.logs || [], archives = remoteEvidence.archiveReferences || [];
 if (remoteEvidence.gates.length > 512 || runs.length > 1000 || logs.length > 4096 || archives.length > 1000 || Buffer.byteLength(JSON.stringify({snapshot,remoteEvidence,pipelines})) > 64*1024*1024) throw Error('Adoption evidence limit exceeded');
 const blockers = copy(snapshot.blockers), targetBindings = new Map(), ids = new Set();
 const packets = new Map(), logPackets = new Map(), remoteGateEvidence = [], gateByKey = new Map();
 function packet(value, provenance) {
  const parsed = parsePipelineRunPacket(typeof value === 'string' ? value : JSON.stringify(value));
  if (parsed.runnerId !== 'agle' || !snapshot.targets.some(target => target.id === parsed.targetId)) throw Error('Remote run escaped original targets');
  const key = parsed.execution.run.id, existing = packets.get(key);
  if (existing && JSON.stringify(existing.execution) !== JSON.stringify(parsed.execution)) {
   blockers.push({kind:'execution-versions',targetId:parsed.targetId,runId:key});
   return;
  }
  packets.set(key,{targetId:parsed.targetId,execution:parsed.execution,provenance});
 }
 for (const item of snapshot.executions) {
  const execution = item.execution, parts = execution?.run?.pipelineId?.split(':');
  const times = [execution?.run?.createdAt,execution?.run?.startedAt,execution?.run?.completedAt,...(execution?.attempts || []).flatMap(attempt => [attempt.startedAt,attempt.completedAt])].filter(Boolean);
  packet({version:1,runnerId:parts?.[0],targetId:parts?.[1],execution,updatedAt:times.sort((a,b) => Date.parse(a)-Date.parse(b)).at(-1)},copy(item.provenance));
 }
 for (const value of runs) packet(value,{kind:'canonical-kv-run',sha256:hash(value)});
 for (const value of logs) {
  const parsed = parsePipelineLogPacket(typeof value === 'string' ? value : JSON.stringify(value));
  if (parsed.runnerId !== 'agle') throw Error('Remote log escaped original device');
  const key = parsed.runId+':'+parsed.stepAttemptId;
  if (logPackets.has(key) && JSON.stringify(logPackets.get(key)) !== JSON.stringify(parsed)) throw Error('Conflicting native log evidence');
  logPackets.set(key,parsed);
 }
 for (const entry of remoteEvidence.gates) {
  if (!entry || Object.keys(entry).some(key => !['reportKey','targetId','stage','value'].includes(key)) || entry.reportKey !== 'package-cd:agle' || !snapshot.targets.some(target => target.id === entry.targetId) || !(entry.value === null || typeof entry.value === 'string')) throw Error('Explicit authoritative native gate required');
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
   if (!binding || Object.keys(binding).some(key => !['targetId','branch'].includes(key)) || !target || target.package !== pipeline.packagePath || targetBindings.has(binding.targetId) || typeof binding.branch !== 'string' || !plan.nodes.some(node => node.branch === binding.branch)) throw Error('Exact original package/branch binding required');
   targetBindings.set(binding.targetId,{pipeline,binding});
  }
  return {pipelineId:pipeline.id,configRevision:pipeline.configRevision,sourceCommit:pipeline.sourceCommit,runs:[],gates:Object.fromEntries(plan.nodes.map(node => [node.key,false])),gateEvidence:[],sourceQueue:[],archiveReferences:[],blockers:[]};
 });
 for (const target of snapshot.targets) if (!targetBindings.has(target.id)) blockers.push({kind:'unmapped-native-target',targetId:target.id});
 for (const pipeline of pipelines) {
  const output = prepared.find(item => item.pipelineId === pipeline.id), bindings = pipeline.legacyTargets;
  const owner = pipeline.packagePath.slice('packages/'.length), ownerRow = snapshot.dispatch.owners.find(row => row.owner === owner);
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
    if (!['succeeded','blocked','cancelled','superseded'].includes(run.status)) { output.blockers.push({kind:'native-run-unresolved',runId:run.id,status:run.status}); continue; }
    const branchNodes = pipeline.nodes.filter(node => node.branch === binding.branch), mapping = new Map();
    for (const step of execution.steps) {
     const matched = branchNodes.filter(node => node.command === step.script && node.agent === step.agent && (node.key.split('/').at(-1) === step.id || node.stageId === step.id));
     if (matched.length !== 1 || [...mapping.values()].some(node => node.key === matched[0]?.key)) { output.blockers.push({kind:'legacy-definition-unmapped',runId:run.id,stepId:step.id}); continue; }
     mapping.set(step.id,matched[0]);
    }
    if (mapping.size !== execution.steps.length || branchNodes.some(node => ![...mapping.values()].some(mapped => mapped.key === node.key))) { output.blockers.push({kind:'legacy-graph-incomplete',targetId:binding.targetId,runId:run.id}); continue; }
    if (execution.attemptsTruncated || execution.attempts.some(attempt => !['succeeded','blocked','cancelled'].includes(attempt.status))) { output.blockers.push({kind:'native-attempts-incomplete',runId:run.id}); continue; }
    let completeLogs = true;
    const commands = branchNodes.map(node => {
     const stepId = [...mapping].find(([,value]) => value.key === node.key)[0];
     const attempts = execution.attempts.filter(attempt => attempt.stepId === stepId).map(attempt => {
      const log = logPackets.get(run.id+':'+attempt.id), logRef = {pipelineId:run.pipelineId,runId:run.id,attemptId:attempt.id,targetId:binding.targetId};
      if (log && (log.targetId !== binding.targetId || log.sourceCommit !== run.sourceCommit || attempt.logRef !== attempt.id)) throw Error('Native command log binding differs');
      const closed = Boolean(log?.complete);
      if (!closed) completeLogs = false;
      return {id:attempt.id,kind:attempt.task?'agent':'command',status:attempt.status === 'succeeded'?'succeeded':attempt.status === 'cancelled'?'interrupted':'failed',startedAt:attempt.startedAt,completedAt:attempt.completedAt,closureConfirmed:closed,
       ...(attempt.exitCode !== null?{exitCode:attempt.exitCode}:{}),...(attempt.signal !== null?{signal:attempt.signal}:{}),...(attempt.task?{task:copy(attempt.task)}:{}),legacyLog:logRef,...(log?{legacyLogEvidence:{sha256:hash(log),complete:log.complete,truncated:log.truncated}}:{})};
     });
     return {id:node.key,key:node.key,status:attempts.at(-1)?.status || 'skipped',...(attempts.length?{}:{reason:'Unattempted in the authoritative legacy run'}),attempts};
    });
    // Preserve the frozen legacy branch only. No dependency node or sibling
    // branch acquires synthetic success from a native package-level outcome.
    const definitionCommand = step => ({id:step.id,...(step.name?{name:step.name}:{}),...(step.script?{command:step.script}:{agent:step.agent})});
    const historicalStages = execution.stages ? execution.stages.map(stage => ({...definitionCommand(stage.command),name:stage.name,
     ...(stage.url?{url:stage.url}:{}),...(stage.text?{text:stage.text}:{}),...(stage.workflows.length?{workflows:stage.workflows.map(definitionCommand)}:{})})) : [];
    if (!execution.stages) for (const step of execution.steps) {
     if (step.script) historicalStages.push(definitionCommand(step));
     else if (historicalStages.length) (historicalStages.at(-1).workflows ||= []).push(definitionCommand(step));
     else throw Error('Original agent-only stage grouping unavailable');
    }
    const historicalConfig = {version:1,name:pipeline.name,cache:copy(pipeline.config.cache),stages:historicalStages};
    compilePipelineConfig(historicalConfig);
    const imported = {id:run.id,pipelineId:pipeline.id,repositoryId:repository.id,sourceCommit:run.sourceCommit,configRevision:pipeline.configRevision,
     config:historicalConfig,nodes:copy(branchNodes),packagePath:pipeline.packagePath,status:run.status==='blocked'?'failed':run.status==='cancelled'?'interrupted':run.status,
     createdAt:run.createdAt,...(run.startedAt?{startedAt:run.startedAt}:{}),...(run.completedAt?{completedAt:run.completedAt}:{}),imported:true,commands,
     legacyDefinition:copy(execution),legacyProvenance:item.provenance,legacyBranch:binding.branch};
    if (run.status === 'succeeded' && commands.some(command => command.status !== 'succeeded')) { output.blockers.push({kind:'native-success-incomplete',runId:run.id});continue; }
    output.runs.push(imported);
    if (!completeLogs) output.blockers.push({kind:'native-command-logs-unavailable',runId:run.id});
   }
   for (const node of pipeline.nodes.filter(node => node.branch === binding.branch)) {
    const leaf = node.key.split('/').at(-1), evidence = gateByKey.get(packageCdGateKey('package-cd:agle',binding.targetId,leaf));
    if (!evidence) { output.blockers.push({kind:'native-gate-unmapped',targetId:binding.targetId,nodeKey:node.key}); continue; }
    output.gates[node.key] = evidence.value.enabled;output.gateEvidence.push({...copy(evidence),nodeKey:node.key});
   }
  }
  for (const node of pipeline.nodes) if (!bindings.some(binding => binding.branch === node.branch)) output.blockers.push({kind:'new-node-requires-adoption',nodeKey:node.key});
  for (const file of snapshot.files) if (file.value?.package === pipeline.packagePath) output.archiveReferences.push({kind:'native-private-state',path:file.path,sha256:file.sha256,bytes:file.bytes,provenance:file.provenance});
  for (const reference of archives) if (reference.packagePath === pipeline.packagePath) output.archiveReferences.push(copy(reference));
  if (output.runs.length > 1000 || output.archiveReferences.length > 2000) throw Error('Pipeline adoption history limit exceeded');
 }
 const result = {version:1,snapshotSha256,repositoryId:repository.id,remoteEvidenceSha256:hash(remoteEvidence),remoteGateEvidence,verifiedLogs:[...logPackets.values()].map(log => ({sha256:hash(log),packet:copy(log)})),pipelines:prepared,blockers};
 result.ready = blockers.length === 0 && prepared.every(pipeline => pipeline.blockers.length === 0);
 if (Buffer.byteLength(JSON.stringify(result)) > 64*1024*1024) throw Error('Adoption plan byte limit exceeded');
 result.sha256 = hash(result);
 function freeze(value) { if (value && typeof value === 'object') { for (const child of Object.values(value)) freeze(child);Object.freeze(value); }return value; }
 return freeze(result);
}
module.exports = {buildLegacyPipelineAdoptionPlan};
