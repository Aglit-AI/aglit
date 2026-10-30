'use strict';
const {mergeRecordedExecutions}=require('./legacy-pipeline-execution-version.cjs');
// Read only after the caller has fenced native admission and holds these exact
// existing journals. This module never opens a database or changes native work.
const fs = require('node:fs');
const path = require('node:path');
const sourceLayout = require('../scripts/package-cd-build-source.cjs');
const {buildRoot} = require('../../../scripts/deploy/pipeline-storage-paths.cjs');
const {createHash} = require('node:crypto');
const {parsePipelineRunPacket, parsePackageCdRecoveryRequest, parsePackageCdBuildRequest} = require('./package-cd-report.cjs');
const MAX_FILE = 1024 * 1024, MAX_TOTAL = 64 * 1024 * 1024, MAX_PATHS = 5000, MAX_ROWS = 200000;
const idPattern = /^[a-z0-9][a-z0-9-]{0,63}$/, shaPattern = /^[a-f0-9]{40}$/;
const uuidPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const schemas = {
 dispatch: {
  observations: 'id owner source_commit observed_at', owners: 'owner observed_id pending_id active_id not_before',
  attempts: 'id owner observation_id requested_source source_commit status created_at finished_at coordinator_pid coordinator_birth worker_pid worker_birth exit_code exit_signal',
  events: 'id owner attempt_id kind source_commit at',
 },
 recovery: {requests: 'request_id target_id request_bytes status reason completed_at resume_digest', claims: 'failure_key request_id'},
 build: {
  attempts: 'target_id request_id request_bytes signature original_digest retained_files retained_failure status reason',
  attempt_events: 'sequence target_id occurred_at kind record_bytes', execution_sources: 'target_id source_commit',
  execution_generations: 'request_id target_id source_commit',
 },
};
function readLegacyPipelineSnapshot({config, dispatchDatabase, recoveryDatabase, buildDatabase}) {
 if (!config || !path.isAbsolute(config.stateDirectory || '') || path.resolve(config.stateDirectory) !== config.stateDirectory || !Array.isArray(config.targets) || !config.targets.length || config.targets.length > 32) throw Error('Bounded native configuration required');
 const root = config.stateDirectory, targets = new Map(), owners = new Set();
 let bytes = 0, rows = 0, paths = 0, directoryEntries = 0;
 const blockers = [], files = [], unavailableHistoricalStates = [], executions = new Map(), seen = new Set();
 function budget(value) { const size = Buffer.byteLength(typeof value === 'string' ? value : JSON.stringify(value)); bytes += size; if (bytes > MAX_TOTAL) throw Error('Native snapshot byte limit exceeded; migration remains held'); }
 function directory(file, privateMode = true) {
  const stat = fs.lstatSync(file);
  if (!stat.isDirectory() || stat.isSymbolicLink() || fs.realpathSync(file) !== file || stat.uid !== process.getuid() || stat.mode & (privateMode ? 0o077 : 0o022)) throw Error('Native directory custody unavailable');
  return stat;
 }
 directory(root);
 for (const target of config.targets) {
  if (!target || !idPattern.test(target.id || '') || targets.has(target.id) || !/^packages\/[a-z0-9-]+$/.test(target.package || '') || !path.isAbsolute(target.directory || '') || path.resolve(target.directory) !== target.directory) throw Error('Configured native target required');
  directory(target.directory, false);
  targets.set(target.id, {id:target.id, package:target.package, directory:target.directory});
  owners.add(target.package.slice(9));
 }
 function table(database, name, expected) {
  if (!database || typeof database.prepare !== 'function') throw Error('Already held native journal required');
  const columns = database.prepare('PRAGMA table_info(' + name + ')').all();
  if (columns.map(column => column.name).join(' ') !== expected) throw Error('Unexpected native journal schema: ' + name);
  // Inspect lengths before materializing any potentially large private record.
  const lengthExpression = expected.split(' ').map(column => 'coalesce(length(CAST(' + column + ' AS BLOB)),0)').join('+');
  const sizes = database.prepare('SELECT ' + lengthExpression + ' AS bytes FROM ' + name + ' ORDER BY rowid LIMIT ' + (MAX_ROWS + 1)).all();
  if (rows + sizes.length > MAX_ROWS || sizes.some(row => row.bytes > MAX_FILE) || sizes.reduce((sum,row) => sum + row.bytes,bytes) > MAX_TOTAL) throw Error('Native journal snapshot limit exceeded; migration remains held');
  const values = database.prepare('SELECT rowid AS snapshot_sequence, * FROM ' + name + ' ORDER BY rowid LIMIT ' + (MAX_ROWS + 1)).all();
  rows += values.length;
  if (rows > MAX_ROWS) throw Error('Native snapshot row limit exceeded; migration remains held');
  for (const value of values) budget(value);
  return values;
 }
 function journal(database, schema) { return Object.fromEntries(Object.entries(schema).map(([name, columns]) => [name, table(database, name, columns)])); }
 const dispatch = journal(dispatchDatabase, schemas.dispatch), recovery = journal(recoveryDatabase, schemas.recovery), build = journal(buildDatabase, schemas.build);
 for (const list of Object.values(dispatch)) for (const row of list) if (!owners.has(row.owner)) throw Error('Unconfigured native package journal scope');
 for (const [name, list] of Object.entries(build)) for (const row of list) if (!targets.has(row.target_id)) throw Error('Unconfigured native build journal scope: ' + name);
 for (const row of recovery.requests) {
  const request = parsePackageCdRecoveryRequest(row.request_bytes);
  if (!request || request.requestId !== row.request_id || request.targetId !== row.target_id || !targets.has(row.target_id)) throw Error('Native recovery request binding differs');
  if (row.status === 'running' || row.status === 'deferred' || row.status === 'blocked' && row.reason === 'interrupted') blockers.push({kind:'recovery-unresolved', targetId:row.target_id, requestId:row.request_id, status:row.status, reason:row.reason});
 }
 for (const claim of recovery.claims) {
  const row = recovery.requests.find(row => row.request_id === claim.request_id), request = row && parsePackageCdRecoveryRequest(row.request_bytes);
  const failureKey = request && hash(JSON.stringify([request.targetId,request.sourceCommit,request.stage,request.failedAt]));
  if (claim.failure_key !== failureKey) throw Error('Native recovery claim binding differs');
 }
 for (const row of build.execution_sources) if (!shaPattern.test(row.source_commit || '')) throw Error('Native execution source invalid');
 for (const owner of dispatch.owners) {
  for (const key of ['observed_id','pending_id']) if (owner[key] !== null && !dispatch.observations.some(row => row.id === owner[key] && row.owner === owner.owner)) throw Error('Native source pointer binding differs');
  if (owner.active_id !== null) {
   const active = dispatch.attempts.find(row => row.id === owner.active_id && row.owner === owner.owner);
   if (!active) throw Error('Native active owner binding differs');
   blockers.push({kind:'owner-active', owner:owner.owner, attemptId:active.id, status:active.status});
  }
 }
 for (const row of dispatch.observations) if (!shaPattern.test(row.source_commit || '')) throw Error('Native observed source invalid');
 for (const row of dispatch.attempts) if (['starting','running','held','interrupted'].includes(row.status)) blockers.push({kind:'dispatch-unresolved', owner:row.owner, attemptId:row.id, status:row.status});
 function within(file, evidenceRoot = root) { const relative = path.relative(evidenceRoot, file); if (!relative || relative.startsWith('../') || path.isAbsolute(relative)) throw Error('Native evidence escaped state directory'); return relative; }
 function validateParents(file, evidenceRoot = root) { directory(evidenceRoot); const relative = within(file,evidenceRoot); let current = evidenceRoot; for (const part of relative.split(path.sep).slice(0,-1)) { current = path.join(current, part); directory(current); } }
 function read(file, provenance, required = false, targetId, evidenceRoot = root) {
  if(evidenceRoot!==root&&evidenceRoot!==buildRoot())throw Error('Unregistered native evidence root');
  const relative = within(file,evidenceRoot);
  if (seen.has(relative)) return;
  if (++paths > MAX_PATHS) throw Error('Native snapshot path limit exceeded; migration remains held');
  seen.add(relative);
  let before;
  try { validateParents(file,evidenceRoot); before = fs.lstatSync(file); }
  catch (error) { if (error.code !== 'ENOENT') throw error; if (required) blockers.push({kind:'state-unavailable', targetId, path:relative}); return; }
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.uid !== process.getuid() || before.mode & 0o077 || before.size > MAX_FILE || fs.realpathSync(file) !== file) throw Error('Private bounded native evidence required');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  let content;
  try {
   const held = fs.fstatSync(fd); content = fs.readFileSync(fd); const after = fs.lstatSync(file), end = fs.fstatSync(fd);
   if (content.length > MAX_FILE || content.length !== held.size || ['dev','ino','size','mtimeMs','ctimeMs'].some(key => before[key] !== held[key] || held[key] !== after[key] || held[key] !== end[key])) throw Error('Native evidence changed during snapshot');
  } finally { fs.closeSync(fd); }
  budget(content.toString('utf8'));
  const text = content.toString('utf8');
  if (!Buffer.from(text).equals(content)) throw Error('Native evidence UTF-8 encoding invalid');
  const value = JSON.parse(text);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Native evidence object required');
  if (value.execution !== undefined) {
   if (!targets.has(targetId) || value.id !== targetId || value.package !== targets.get(targetId).package || value.execution.run?.sourceCommit !== value.sha) throw Error('Native execution target binding differs');
   const execution = value.execution, times = [execution.run?.createdAt, execution.run?.startedAt, execution.run?.completedAt, ...((execution.attempts || []).flatMap(attempt => [attempt.startedAt,attempt.completedAt]))].filter(time => time !== null && time !== undefined);
   const latest = times.sort((a,b) => Date.parse(a)-Date.parse(b)).at(-1);
   const packet = parsePipelineRunPacket(JSON.stringify({version:1,runnerId:'agle',targetId,execution,updatedAt:latest}));
   const prior = executions.get(execution.run.id);
   const recorded={execution:packet.execution,provenance:{path:relative,sha256:hash(content)}};
   const selected=prior?mergeRecordedExecutions(prior,recorded):recorded;
   if(!selected)blockers.push({kind:'execution-versions',targetId,runId:execution.run.id});
   else executions.set(execution.run.id,selected);
  }
  files.push({path:relative, sha256:hash(content), bytes:content.length, provenance, value});
 }
 function buildState(targetId, requestId, provenance, required = true) {
  if (!targets.has(targetId) || !uuidPattern.test(requestId || '')) throw Error('Native build path identity invalid');
  const attempt=sourceLayout.attemptRoot(root,targetId,requestId),evidenceRoot=path.dirname(path.dirname(path.dirname(attempt)));
  const file=path.join(attempt,'state.json'),relative=within(file,evidenceRoot);
  read(file, provenance, required, targetId,evidenceRoot);
  if(!required&&!files.some(value=>value.path===relative)&&!unavailableHistoricalStates.some(value=>value.path===relative))unavailableHistoricalStates.push({targetId,path:relative,provenance});
  return files.find(value=>value.path===relative);
 }
 // An active build intent is a durable continuation, not necessarily a live
 // command. Preserve it unchanged when exact failed-command closure is proven
 // by both its private state and the original native dispatch journal.
 const closedBuildIntents=[];
 function closedBuildIntent(row,file) {
  const state=file?.value,run=state?.execution?.run,attempts=state?.execution?.attempts;
  const generation=build.execution_generations.find(value=>value.target_id===row.target_id&&value.request_id===row.request_id);
  const source=generation?.source_commit??build.execution_sources.find(value=>value.target_id===row.target_id)?.source_commit;
  if(row.status!=='active'||!shaPattern.test(source||'')||state?.id!==row.target_id||state?.package!==targets.get(row.target_id).package||state?.sha!==source||
    !['attention','build-failed','waiting'].includes(state.phase)||state.failureCommandClosed!==true||state.nativeClosureUnconfirmed===true||
    run?.status!=='blocked'||run.sourceCommit!==source||!Number.isFinite(Date.parse(run.startedAt))||!Number.isFinite(Date.parse(run.completedAt))||Date.parse(run.startedAt)>Date.parse(run.completedAt)||
    state.execution.attemptsTruncated!==false||!Array.isArray(attempts)||!attempts.length||attempts.some(value=>!['succeeded','blocked','cancelled'].includes(value.status)||
      !Number.isFinite(Date.parse(value.startedAt))||!Number.isFinite(Date.parse(value.completedAt))||Date.parse(value.startedAt)>Date.parse(value.completedAt)||Date.parse(value.completedAt)>Date.parse(run.completedAt)))return false;
  const owner=state.package.slice(9),worker=dispatch.attempts.find(value=>value.owner===owner&&value.source_commit===source&&value.status==='closed'&&
    Number.isSafeInteger(value.worker_pid)&&value.worker_pid>1&&typeof value.worker_birth==='string'&&value.worker_birth.length>0&&Number.isInteger(value.exit_code)&&value.exit_signal===null&&
    Number.isFinite(Date.parse(value.created_at))&&Date.parse(value.created_at)<=Date.parse(run.startedAt)&&Number.isFinite(Date.parse(value.finished_at))&&Date.parse(value.finished_at)>=Date.parse(run.completedAt)&&
    dispatch.events.some(event=>event.owner===owner&&event.attempt_id===value.id&&event.kind==='workflow-closed'&&event.at===value.finished_at));
  if(!worker)return false;
  closedBuildIntents.push({targetId:row.target_id,requestId:row.request_id,sourceCommit:source,stateSha256:file.sha256,dispatchAttemptId:worker.id,workerPid:worker.worker_pid,workerBirth:worker.worker_birth,finishedAt:worker.finished_at});
  return true;
 }
 for (const target of targets.values()) read(path.join(root,target.id+'.json'),'original-target',false,target.id);
 for (const row of build.attempts) {
  const request = parsePackageCdBuildRequest(row.request_bytes);
  if (!request || request.requestId !== row.request_id || request.targetId !== row.target_id) throw Error('Native build request binding differs');
  const file=buildState(row.target_id,row.request_id,'build-attempt',!(row.status==='blocked'&&row.reason==='stale-state'));
  if (['preparing','active'].includes(row.status)&&!closedBuildIntent(row,file)) blockers.push({kind:'build-unresolved',targetId:row.target_id,requestId:row.request_id,status:row.status});
 }
 for (const row of build.execution_generations) { if (!uuidPattern.test(row.request_id || '') || row.source_commit !== null && !shaPattern.test(row.source_commit || '')) throw Error('Native execution generation invalid'); buildState(row.target_id,row.request_id,'execution-generation',build.attempts.some(value=>value.target_id===row.target_id&&value.request_id===row.request_id&&!(value.status==='blocked'&&value.reason==='stale-state'))); }
 for (const row of build.attempt_events) {
  if (Buffer.byteLength(row.record_bytes) > MAX_FILE) throw Error('Native build event too large');
  const event = JSON.parse(row.record_bytes);
  if (event.record?.request_id !== undefined) {
   if (event.record.target_id !== row.target_id) throw Error('Native predecessor target differs');
   buildState(row.target_id,event.record.request_id,'build-event:'+row.sequence,build.attempts.some(value=>value.target_id===row.target_id&&value.request_id===event.record.request_id&&!(value.status==='blocked'&&value.reason==='stale-state')));
  }
 }
 function entries(directoryPath, optional = true) {
  try { directory(directoryPath); } catch (error) { if (optional && error.code === 'ENOENT') return []; throw error; }
  const handle = fs.opendirSync(directoryPath), result = [];
  try { let entry; while ((entry = handle.readSync()) !== null) { if (++directoryEntries > MAX_PATHS) throw Error('Native evidence directory limit exceeded'); result.push(entry); } } finally { handle.closeSync(); }
  return result.sort((a,b) => a.name.localeCompare(b.name));
 }
 for (const entry of entries(path.join(root,'superseded'))) {
  const match = /^([a-z0-9][a-z0-9-]{0,63})-([a-f0-9]{40})-([a-f0-9-]{36})\.json$/.exec(entry.name);
  if (!entry.isFile() || !match || !targets.has(match[1]) || !uuidPattern.test(match[3])) throw Error('Unexpected native superseded evidence');
  read(path.join(root,'superseded',entry.name),'superseded',true,match[1]);
 }
 for (const target of targets.values()) {
  const closedRoot = path.join(root,'recovery','closed-commands',target.id);
  for (const occurrence of entries(closedRoot)) {
   if (!occurrence.isDirectory() || !/^[a-f0-9]{64}$/.test(occurrence.name)) throw Error('Unexpected native closed-command occurrence');
   const occurrenceRoot = path.join(closedRoot,occurrence.name);
   for (const entry of entries(occurrenceRoot,false)) {
    if (!entry.isFile() || entry.name !== 'failed-state.json' && !/^[a-f0-9]{40}\.[a-f0-9]{64}\.json$/.test(entry.name)) throw Error('Unexpected native closed-command evidence');
    read(path.join(occurrenceRoot,entry.name),'closed-command',true,target.id);
   }
  }
 }
 // Never include config/report credentials. These native records are PRIVATE
 // evidence, not a public projection and not authorization to resume work.
 const targetStates = [...targets.values()].map(target => {
  const attempt = build.attempts.find(row => row.target_id === target.id);
  const selectedPath = attempt && ['active','completed','superseded'].includes(attempt.status)
   ? path.join('build-attempts',target.id,attempt.request_id,'state.json') : target.id+'.json';
  const file = files.find(value => value.path === selectedPath);
  const generation = attempt && build.execution_generations.find(row => row.request_id === attempt.request_id && row.target_id === target.id);
  const legacySource = build.execution_sources.find(row => row.target_id === target.id);
  const sourceCommit = file?.value.sha;
  if (sourceCommit !== undefined && !shaPattern.test(sourceCommit)) throw Error('Selected native target source invalid');
  return {targetId:target.id,path:selectedPath,available:Boolean(file),sha256:file?.sha256 ?? null,sourceCommit:sourceCommit ?? null,
   buildRequestId:attempt?.request_id ?? null,generationSource:generation ? generation.source_commit : legacySource?.source_commit ?? null};
 });
 const snapshot = {version:1,targets:[...targets.values()],dispatch,recovery,build,files,targetStates,executions:[...executions.values()],unavailableHistoricalStates,...(closedBuildIntents.length?{closedBuildIntents}:{}),blockers,totals:{bytes,rows,paths}};
 snapshot.sha256 = hash(Buffer.from(JSON.stringify(snapshot)));
 function freeze(value) { if (value && typeof value === 'object') { for (const child of Object.values(value)) freeze(child); Object.freeze(value); } return value; }
 return freeze(snapshot);
}
module.exports = {readLegacyPipelineSnapshot};
