'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { parsePackageCdRecoveryRequest, parsePackageCdRecoveryStatus, parsePipelineExecution } = require('../src/package-cd-report.cjs');

const failureKey = request => createHash('sha256').update(JSON.stringify([
  request.targetId, request.sourceCommit, request.stage, request.failedAt,
])).digest('hex');
const requestBytes = request => JSON.stringify({
  requestId: request.requestId, action: request.action, targetId: request.targetId, sourceCommit: request.sourceCommit,
  stage: request.stage, failedAt: request.failedAt, requestedAt: request.requestedAt,
});
const resumeDigest = state => createHash('sha256').update(JSON.stringify([
  state.phase, state.sha, state.stage ?? null, state.failedAt ?? null, state.signature, state.completedStages,
])).digest('hex');
const storedRequest = record => parsePackageCdRecoveryRequest(record.request_bytes);
const recoveryStatus = (request, status, reason, completedAt) => parsePackageCdRecoveryStatus({
  requestId: request.requestId, status, requestedAt: request.requestedAt,
  ...(reason ? { reason } : {}), ...(completedAt ? { completedAt } : {}),
});

/** Read committed history without creating a journal, taking a queue lease or
 * attaching an earlier retry to the current release occurrence. */
function readRecordedRecovery(stateDirectory, targetId) {
  const canonical = value => process.platform === 'win32' ? value.toLowerCase() : value;
  const directory = fs.lstatSync(stateDirectory);
  if (!directory.isDirectory() || directory.isSymbolicLink() || canonical(fs.realpathSync(stateDirectory)) !== canonical(path.resolve(stateDirectory)) ||
      process.platform !== 'win32' && (directory.uid !== process.getuid() || directory.mode & 0o077)) throw Error('Private recovery state required');
  const file = path.join(stateDirectory, 'recovery.sqlite');
  let info;
  try { info = fs.lstatSync(file); } catch (error) { if (error.code === 'ENOENT') return undefined; throw error; }
  if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || canonical(fs.realpathSync(file)) !== canonical(file) ||
      process.platform !== 'win32' && (info.uid !== process.getuid() || info.mode & 0o077)) throw Error('Private recovery journal required');
  const database = new DatabaseSync(file, {readOnly:true});
  try {
    const record = database.prepare('SELECT * FROM requests WHERE target_id = ? ORDER BY rowid DESC LIMIT 1').get(targetId);
    if (!record) return undefined;
    const request = storedRequest(record);
    if (!request || request.targetId !== targetId || request.requestId !== record.request_id) throw Error('Original recovery record differs');
    return recoveryStatus(request, record.status, record.reason, record.completed_at);
  } finally { database.close(); }
}

/** Called only by the existing native runner while it holds its queue lock.
 * This separate database commits before release admission: the runner's lock
 * database intentionally keeps an uncommitted exclusive transaction open. */
function createRecoveryJournal(stateDirectory) {
  const canonical = value => process.platform === 'win32' ? value.toLowerCase() : value;
  const directory = fs.lstatSync(stateDirectory);
  if (!directory.isDirectory() || directory.isSymbolicLink() || canonical(fs.realpathSync(stateDirectory)) !== canonical(path.resolve(stateDirectory)) ||
      process.platform !== 'win32' && (directory.uid !== process.getuid() || (directory.mode & 0o077))) throw Error('Private recovery state required');
  const file = path.join(stateDirectory, 'recovery.sqlite');
  try { fs.closeSync(fs.openSync(file, 'wx', 0o600)); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  const info = fs.lstatSync(file);
  if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || canonical(fs.realpathSync(file)) !== canonical(file) ||
      process.platform !== 'win32' && (info.uid !== process.getuid() || (info.mode & 0o077))) throw Error('Private recovery journal required');
  const database = new DatabaseSync(file);
  database.exec(`PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS requests (
      request_id TEXT PRIMARY KEY, target_id TEXT NOT NULL, request_bytes TEXT NOT NULL,
      status TEXT NOT NULL, reason TEXT, completed_at TEXT, resume_digest TEXT
    );
    CREATE INDEX IF NOT EXISTS requests_target_status ON requests (target_id, status);
    CREATE TABLE IF NOT EXISTS claims (
      failure_key TEXT PRIMARY KEY, request_id TEXT NOT NULL UNIQUE
    );`);
  const get = database.prepare('SELECT * FROM requests WHERE request_id = ?');
  const claimed = database.prepare('SELECT r.* FROM claims c JOIN requests r ON r.request_id = c.request_id WHERE c.failure_key = ?');
  const unresolved = database.prepare("SELECT * FROM requests WHERE target_id = ? AND (status = 'running' OR status = 'blocked' AND reason = 'interrupted') LIMIT 1");
  const deferred = database.prepare("SELECT * FROM requests WHERE target_id = ? AND status = 'deferred' ORDER BY rowid DESC LIMIT 1");
  const insert = database.prepare('INSERT INTO requests (request_id, target_id, request_bytes, status, reason, completed_at, resume_digest) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const finish = database.prepare('UPDATE requests SET status = ?, reason = ?, completed_at = ?, resume_digest = ? WHERE request_id = ?');
  return {
    get: id => get.get(id),
    claimed: request => claimed.get(failureKey(request)),
    unresolved: targetId => unresolved.get(targetId),
    deferred: targetId => deferred.get(targetId),
    block(request, reason, completedAt) { insert.run(request.requestId, request.targetId, requestBytes(request), 'blocked', reason, completedAt, null); },
    start(request, state, completedAt) {
      database.exec('BEGIN IMMEDIATE');
      try {
        insert.run(request.requestId, request.targetId, requestBytes(request), 'deferred', null, completedAt, resumeDigest(state));
        database.prepare('INSERT INTO claims (failure_key, request_id) VALUES (?, ?)').run(failureKey(request), request.requestId);
        database.exec('COMMIT');
      } catch (error) { database.exec('ROLLBACK'); throw error; }
    },
    running(id) {
      const result = database.prepare("UPDATE requests SET status = 'running', reason = NULL, completed_at = NULL, resume_digest = NULL WHERE request_id = ? AND status IN ('deferred', 'running')").run(id);
      if (result.changes !== 1) throw Error('Original recovery claim unavailable');
    },
    finish(id, status, reason, completedAt, state) { finish.run(status, reason ?? null, completedAt, state ? resumeDigest(state) : null, id); },
    close() { database.close(); },
  };
}

/** Native held outcomes remain authoritative even when remote KV is missing,
 * stale or unavailable. Every ordinary/CLI release must pass this lookup. */
async function reconcileRecovery({ target, journal, report, now = () => new Date().toISOString() }) {
  const pending = journal.unresolved(target.id);
  if (!pending) return false;
  const request = storedRequest(pending);
  if (!request || request.targetId !== target.id) throw Error('Original recovery hold unavailable');
  const completedAt = pending.status === 'running' ? now() : pending.completed_at;
  if (pending.status === 'running') journal.finish(request.requestId, 'blocked', 'interrupted', completedAt);
  await report(recoveryStatus(request, 'blocked', 'interrupted', completedAt));
  return true;
}

/** A remote request supplies only a selector for one already-failed native
 * occurrence. It never supplies a path, command, source override or new target.
 * Retained running claims are uncertain outcomes, never permission to replay. */
async function consumeRecovery({ request, target, state, signature, sourceCommit, journal, execute, readState, report, admit, now = () => new Date().toISOString() }) {
  request = parsePackageCdRecoveryRequest(JSON.stringify(request));
  if (!request) return { retried: false, hold: false };
  const status = (phase, reason, completedAt) => recoveryStatus(request, phase, reason, completedAt);
  const existing = journal.get(request.requestId);
  if (existing) {
    if (existing.request_bytes !== requestBytes(request)) {
      await report(status('blocked', 'stale-state', now()));
      return { retried: false, hold: true };
    }
    if (existing.status === 'running') {
      journal.finish(request.requestId, 'blocked', 'interrupted', now());
      await report(status('blocked', 'interrupted', journal.get(request.requestId).completed_at));
      return { retried: false, hold: true };
    }
    if (existing.status !== 'deferred') {
      // Completed history must not be attached to a later unrelated release.
      if (state.recovery?.requestId === request.requestId) await report(status(existing.status, existing.reason, existing.completed_at));
      return { retried: false, hold: existing.reason === 'interrupted' };
    }
  }
  let reason;
  if (request.targetId !== target.id || state.sha !== request.sourceCommit ||
      (existing?.status === 'deferred' ? existing.resume_digest !== resumeDigest(state) :
        !['attention', 'build-failed'].includes(state.phase) || state.stage !== request.stage || state.failedAt !== request.failedAt) ||
      !['build', ...target.stages].includes(request.stage) || state.completedStages?.includes(request.stage)) reason = 'stale-state';
  else if (state.signature !== signature) reason = 'configuration-changed';
  else if (sourceCommit !== request.sourceCommit) reason = 'source-changed';
  const previous = journal.claimed(request);
  if (previous && previous.request_id !== request.requestId) {
    reason = previous.status === 'running' || previous.reason === 'interrupted' ? 'interrupted' : 'stale-state';
    if (previous.status === 'running') journal.finish(previous.request_id, 'blocked', 'interrupted', now());
  }
  if (reason) {
    const completedAt = now();
    if (existing) journal.finish(request.requestId, 'blocked', reason, completedAt);
    else journal.block(request, reason, completedAt);
    await report(status('blocked', reason, completedAt));
    return { retried: false, hold: reason === 'interrupted' };
  }
  // A request is an exact retry selector, not proof that an external upload
  // failed. Observe closure and adapter-native publication before claiming it.
  // An unadmitted request remains in KV for the same locked owner to observe;
  // there is no consumed failure claim and no publication may be replayed.
  const admission = await admit({target, state, request, failureFingerprint:failureKey(request)});
  if (admission?.allowed !== true) {
    const reason = ['publication-unconfirmed','native-work-active','reconciliation-unavailable'].includes(admission?.reason) ? admission.reason : 'reconciliation-unavailable';
    await report(status('blocked', reason, now()));
    return {retried:false, hold:true};
  }
  // A deferred claim has admitted no unsettled command. Each real command
  // boundary durably marks running before its native child can be started.
  if (!existing) journal.start(request, state, now());
  await report(status('deferred', undefined, now()));
  let outcome = 'deferred', failure;
  try {
    const result = await execute(() => {
      journal.running(request.requestId);
      const running = status('running');
      // Best-effort publication cannot delay the fresh command-boundary gate.
      void report(running).catch(() => {});
      return running;
    }, admission);
    if (result?.superseded === true) { outcome = 'blocked'; failure = 'source-changed'; }
    else if (result?.completed === true) outcome = 'completed';
  } catch (error) {
    if (error.recoveryCompleted === true && !error.nativeClosureUnconfirmed) outcome = 'completed';
    else if (error.packageCommandStarted === false && error.capacityReason) outcome = 'deferred';
    else { outcome = 'blocked'; failure = error.nativeClosureUnconfirmed ? 'interrupted' : 'retry-failed'; }
  }
  const completedAt = now();
  journal.finish(request.requestId, outcome, failure, completedAt, outcome === 'deferred' ? readState() : undefined);
  await report(status(outcome, failure, completedAt));
  return { retried: true, hold: failure === 'interrupted', failed: outcome === 'blocked' && failure !== 'source-changed' };
}

// A successful publication retry remains historical. Only its exact private
// claim can discharge the reported recovery at a later held QA boundary.
function completedCanaryRecovery({state,target,journal,requested}) {
  if(process.platform!=='darwin'||!['packages/desktop-app','packages/host-app'].includes(target.package))throw Error('Mac publication recovery required');
  const status=parsePackageCdRecoveryStatus(state.recovery),record=journal.get(status.requestId),request=record&&storedRequest(record);
  const execution=parsePipelineExecution(state.execution),attempts=execution.attempts,success=attempts.at(-1);
  const failed=request&&attempts.filter(row=>row.stepId==='canary'&&row.status==='blocked'&&Number.isInteger(row.exitCode)&&row.exitCode!==0&&row.signal===null&&
    Date.parse(row.completedAt)<=Date.parse(request.failedAt)&&Date.parse(request.failedAt)<=Date.parse(request.requestedAt)).at(-1);
  if(status.status!=='completed'||status.reason!==undefined||!record||record.request_id!==status.requestId||record.status!=='completed'||record.reason!==null||record.resume_digest!==null||record.target_id!==target.id||
      !request||request.requestId!==status.requestId||requestBytes(request)!==record.request_bytes||request.targetId!==target.id||request.sourceCommit!==state.sha||request.stage!=='canary'||request.failedAt!==state.failedAt||
      request.requestedAt!==status.requestedAt||record.completed_at!==status.completedAt||JSON.stringify(journal.claimed(request))!==JSON.stringify(record)||
      journal.deferred(target.id)||journal.unresolved(target.id)||requested&&requestBytes(parsePackageCdRecoveryRequest(JSON.stringify(requested)))!==record.request_bytes||
      !failed||!success||success.stepId!=='canary'||success.status!=='succeeded'||success.exitCode!==0||success.signal!==null||failed.runId!==state.execution.run.id||success.runId!==state.execution.run.id||
      !Number.isFinite(Date.parse(failed.startedAt))||Date.parse(failed.startedAt)>Date.parse(failed.completedAt)||
      !Number.isFinite(Date.parse(success.startedAt))||Date.parse(request.requestedAt)>Date.parse(success.startedAt)||Date.parse(success.startedAt)>Date.parse(success.completedAt)||Date.parse(success.completedAt)>Date.parse(status.completedAt))throw Error('Exact completed Canary recovery required');
  return {request,status:{...status},failedAttemptId:failed.id,successfulAttemptId:success.id,recordSha256:createHash('sha256').update(JSON.stringify(record)).digest('hex')};
}

// A retained selector for a completed older source is history, not a retry of
// this clean run. Its exact private claim must predate the current run.
function historicalCanaryRecovery({state,target,journal,requested,isAncestor}) {
  if(process.platform!=='darwin'||!['packages/desktop-app','packages/host-app'].includes(target.package)||(target.platform||process.platform)!=='darwin'||state.recovery!==undefined)throw Error('Historical Mac recovery required');
  const request=parsePackageCdRecoveryRequest(JSON.stringify(requested)),record=request&&journal.get(request.requestId),execution=parsePipelineExecution(state.execution);
  const status=parsePackageCdRecoveryStatus({requestId:request?.requestId,status:'completed',requestedAt:request?.requestedAt,completedAt:record?.completed_at});
  if(!request||!record||record.request_id!==request.requestId||record.target_id!==target.id||record.status!=='completed'||record.reason!==null||record.resume_digest!==null||
      request.targetId!==target.id||request.stage!=='canary'||request.sourceCommit===state.sha||requestBytes(request)!==record.request_bytes||
      JSON.stringify(journal.claimed(request))!==JSON.stringify(record)||journal.deferred(target.id)||journal.unresolved(target.id)||
      execution.run.sourceCommit!==state.sha||!Number.isFinite(Date.parse(record.completed_at))||Date.parse(request.failedAt)>Date.parse(request.requestedAt)||
      Date.parse(request.requestedAt)>Date.parse(record.completed_at)||Date.parse(record.completed_at)>Date.parse(execution.run.createdAt)||
      isAncestor?.(request.sourceCommit,state.sha)!==true)throw Error('Exact historical Canary recovery required');
  return {request,status,historical:true,recordSha256:createHash('sha256').update(JSON.stringify(record)).digest('hex')};
}

module.exports = { createRecoveryJournal, readRecordedRecovery, reconcileRecovery, consumeRecovery, storedRequest, completedCanaryRecovery, historicalCanaryRecovery };
