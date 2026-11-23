'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { spawn, execFileSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');

const aliases = Object.freeze({ 'pipeline-app': 'public-api' });
const owners = new Set(['public-api', 'web-app', 'model-proxy-service', 'mobile-app', 'desktop-app', 'host-app']);
const commitPattern = /^[a-f0-9]{40}$/;
const attemptPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const busyExitCode = 75;
const ownedLanes = new Set();
let ownIdentity;
function validatePackageOwner(owner) {
  if (typeof owner !== 'string' || !owners.has(owner)) throw Error('Unknown canonical package owner');
  return owner;
}
/** Package aliases share publication custody. Platform/build variants of one
 * package also share a lane, even when they have separate source checkouts. */
function canonicalPackageOwner(target) {
  const value = typeof target === 'string' ? target : target?.package;
  if (typeof value !== 'string') throw Error('Package identity required');
  const name = value.startsWith('packages/') ? value.slice('packages/'.length) : value;
  return validatePackageOwner(aliases[name] || name);
}
function privateDirectory(directory, create = false) {
  if (create) { try { fs.mkdirSync(directory, { mode: 0o700 }); } catch (error) { if (error.code !== 'EEXIST') throw error; } }
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink() || fs.realpathSync(directory) !== path.resolve(directory) ||
      typeof process.getuid === 'function' && (stat.uid !== process.getuid() || stat.mode & 0o077)) throw Error('Private package dispatch directory required');
}
function dispatchDirectory(stateDirectory) {
  if (!path.isAbsolute(stateDirectory)) throw Error('Absolute package state directory required');
  privateDirectory(stateDirectory);
  const directory = path.join(stateDirectory, 'package-dispatch');
  privateDirectory(directory, true);
  return directory;
}
function privateDatabase(file) {
  try { fs.closeSync(fs.openSync(file, 'wx', 0o600)); } catch (error) { if (error.code !== 'EEXIST') throw error; }
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || fs.realpathSync(file) !== file ||
      typeof process.getuid === 'function' && (stat.uid !== process.getuid() || stat.mode & 0o077)) throw Error('Private package dispatch database required');
  return new DatabaseSync(file);
}
/** Held by the PACKAGE WORKER for its entire awaited workflow, including waits
 * for a separately releasable heavy-resource lease. Never remove a lock file or
 * infer ownership from a PID/path scan; SQLite releases this lease on exit. */
function acquirePackageLane(stateDirectory, owner) {
  validatePackageOwner(owner);
  const database = privateDatabase(path.join(dispatchDirectory(stateDirectory), owner + '-lease.sqlite'));
  try { database.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE'); }
  catch (error) {
    database.close();
    if (Number.isInteger(error.errcode) && [5,6].includes(error.errcode & 255) || /^(?:SQLITE_BUSY|SQLITE_LOCKED)$/.test(error.code || '')) return { busy: true };
    throw error;
  }
  const key = path.join(path.resolve(stateDirectory),owner);
  ownedLanes.add(key);
  let closed = false;
  return { busy: false, close() { if (!closed) { closed = true; try { database.close(); } finally { ownedLanes.delete(key); } } } };
}
function requireOwnedLane(stateDirectory, owner) {
  if (!ownedLanes.has(path.join(path.resolve(stateDirectory),owner))) throw Error('Current worker package lease required');
}
/** Audit metadata only. It neither proves descendant closure nor grants a lease. */
function nativeProcessIdentity(pid = process.pid) {
  if (!Number.isSafeInteger(pid) || pid < 1) throw Error('Native process identity required');
  if (pid === process.pid && ownIdentity) return { ...ownIdentity };
  let birth = null;
  try {
    if (process.platform === 'darwin' || process.platform === 'linux') {
      const value = execFileSync('/bin/ps', ['-p', String(pid), '-o', 'lstart='], { encoding: 'utf8', timeout: 3000, maxBuffer: 1024, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
      if (/^[A-Za-z]{3} [A-Za-z]{3}\s+\d{1,2} \d{2}:\d{2}:\d{2} \d{4}$/.test(value)) birth = value;
    } else if (process.platform === 'win32') {
      // CIM records microsecond precision; retain its exact witness format without
      // the cold WMI query, which can exhaust this bounded process lookup.
      const command = '$d=[Diagnostics.Process]::GetProcessById(' + pid + ').StartTime.ToUniversalTime();$d.AddTicks(-($d.Ticks % 10)).ToString("o",[Globalization.CultureInfo]::InvariantCulture)';
      const value = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { encoding: 'utf8', timeout: 3000, maxBuffer: 1024, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
      if (/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d+Z$/.test(value)) birth = value;
    }
  } catch { /* An unavailable birth is explicit; it is never fabricated. */ }
  if (pid === process.pid && birth !== null) ownIdentity = { pid, birth };
  return { pid, birth };
}
function timestamp(value) {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) throw Error('Canonical observation timestamp required');
  return value;
}
function identity(value) {
  if (!value || !Number.isSafeInteger(value.pid) || value.pid < 1 || value.birth !== null && (typeof value.birth !== 'string' || value.birth.length > 96 || /[\r\n\0]/.test(value.birth))) throw Error('Native dispatch identity required');
  return value;
}
/** All history is append-only except a terminal attempt's exit metadata. owners
 * holds one active pointer and one pending HEAD pointer. Coalescing replaces
 * only pending, and retains both the observations and supersession events. */
function createDispatchJournal(stateDirectory) {
  const database = privateDatabase(path.join(dispatchDirectory(stateDirectory), 'journal.sqlite'));
  database.exec(`PRAGMA busy_timeout=3000; PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS observations (id INTEGER PRIMARY KEY, owner TEXT NOT NULL, source_commit TEXT NOT NULL, observed_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS owners (owner TEXT PRIMARY KEY, observed_id INTEGER, pending_id INTEGER, active_id TEXT, not_before INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS attempts (id TEXT PRIMARY KEY, owner TEXT NOT NULL, observation_id INTEGER, requested_source TEXT, source_commit TEXT, status TEXT NOT NULL,
      created_at TEXT NOT NULL, finished_at TEXT, coordinator_pid INTEGER NOT NULL, coordinator_birth TEXT, worker_pid INTEGER, worker_birth TEXT, exit_code INTEGER, exit_signal TEXT);
    CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY, owner TEXT NOT NULL, attempt_id TEXT, kind TEXT NOT NULL, source_commit TEXT, at TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS attempts_owner ON attempts(owner, created_at);
    CREATE INDEX IF NOT EXISTS attempts_owner_sequence ON attempts(owner);
    CREATE INDEX IF NOT EXISTS events_attempt_kind ON events(owner,attempt_id,kind);`);
  const row = owner => database.prepare('SELECT * FROM owners WHERE owner = ?').get(validatePackageOwner(owner));
  const attempt = id => database.prepare('SELECT * FROM attempts WHERE id = ?').get(id);
  const observation = id => id == null ? null : database.prepare('SELECT * FROM observations WHERE id = ?').get(id);
  const event = (owner, id, kind, source, at) => database.prepare('INSERT INTO events(owner,attempt_id,kind,source_commit,at) VALUES (?,?,?,?,?)').run(owner,id,kind,source,at);
  const transaction = action => {
    database.exec('BEGIN IMMEDIATE');
    try { const value = action(); database.exec('COMMIT'); return value; } catch (error) { database.exec('ROLLBACK'); throw error; }
  };
  const activeAttempt = (owner, id) => {
    validatePackageOwner(owner);
    if (!attemptPattern.test(id || '') || row(owner)?.active_id !== id) throw Error('Original package dispatch attempt required');
    const current = attempt(id);
    if (!current || current.owner !== owner) throw Error('Original package dispatch binding required');
    return current;
  };
  const currentWorker = (owner, id) => {
    requireOwnedLane(stateDirectory,owner);
    const current = activeAttempt(owner,id), worker = nativeProcessIdentity();
    if (current.worker_pid !== worker.pid || current.worker_birth !== null && current.worker_birth !== worker.birth ||
        process.env.AGLIT_PACKAGE_CD_DISPATCH_ATTEMPT !== id || process.env.AGLIT_PACKAGE_CD_PACKAGE_OWNER !== owner) throw Error('Original native package worker required');
    return current;
  };
  // A positively recorded lane-busy exit occurred before attachWorker and any
  // package command. It is custody history, never a failed/passed workflow.
  const unadmittedBusy = prior => prior.status==='busy' && prior.source_commit===null && prior.exit_code===busyExitCode && prior.exit_signal===null &&
    database.prepare("SELECT at FROM events WHERE owner=? AND attempt_id=? AND kind='worker-busy' LIMIT 1").get(prior.owner,prior.id)?.at===prior.finished_at &&
    !database.prepare("SELECT 1 FROM events WHERE owner=? AND attempt_id=? AND (kind IN ('worker-admitted','source-admitted') OR kind LIKE 'target-source-admitted:%') LIMIT 1").get(prior.owner,prior.id);
  function closedCommandPredecessor(owner,id,failedSource,targetId,failedAt,successfulPaused=false,nativeInputCycle=false) {
      validatePackageOwner(owner);
      if(nativeInputCycle&&(process.platform!=='darwin'||owner!=='host-app'||targetId!=='host-mac-store'||successfulPaused))throw Error('Original Host Mac Store input cycle required');
      if(successfulPaused&&(process.platform!=='darwin'||!['desktop-app','host-app'].includes(owner)))throw Error('Paused Mac package publication required');
      if(!commitPattern.test(failedSource||'')||!/^[a-z0-9][a-z0-9-]{0,63}$/.test(targetId||'')||typeof failedAt!=='string'||!Number.isFinite(Date.parse(failedAt)))throw Error('Exact failed package command required');
      const current=currentWorker(owner,id);
      // A sibling target may already have finished its frozen source in this
      // worker. Target events, rather than the first sibling's package SHA,
      // identify whether this target has admitted the newly requested source.
      if(current.status!=='running'||!commitPattern.test(current.requested_source||'')||(nativeInputCycle?current.requested_source!==failedSource:current.requested_source===failedSource))throw Error('Unadmitted package source/input cycle required');
      const kind='target-source-admitted:'+targetId;
      const sourceFor=attemptId=>database.prepare('SELECT source_commit,at FROM events WHERE owner=? AND attempt_id=? AND kind=? LIMIT 1').get(owner,attemptId,kind);
      const admitted=sourceFor(id);
      if(admitted&&(!successfulPaused||admitted.source_commit!==failedSource))throw Error('Current package target already admitted source work');
      const page=database.prepare('SELECT rowid AS history_sequence,* FROM attempts WHERE owner=? AND rowid<? ORDER BY rowid DESC LIMIT 64');
      let cursor=database.prepare('SELECT rowid AS history_sequence FROM attempts WHERE id=?').get(id)?.history_sequence;
      if(!Number.isSafeInteger(cursor)||cursor<1)throw Error('Original package history cursor required');
      const closedHash=require('node:crypto').createHash('sha256'),closedNative=new Set();
      let closedCount=0;
      const deadline=Date.now()+5000;
      const retain=prior=>{closedHash.update(JSON.stringify(prior)+'\n');closedCount+=1;if(!Number.isSafeInteger(closedCount))throw Error('Package history count unavailable');};
      let before=Date.parse(current.created_at);
      if(!Number.isFinite(before))throw Error('Original package dispatch timestamp required');
      for(;;){
        if(Date.now()>deadline)throw Error('Package history observation exceeded its time budget; preserve the failed command');
        const predecessors=page.all(owner,cursor);
        if(!predecessors.length)break;
        for(const {history_sequence,...prior} of predecessors){
        if(!Number.isSafeInteger(history_sequence)||history_sequence<1||history_sequence>=cursor)throw Error('Original package history order required');
        cursor=history_sequence;
        const created=Date.parse(prior.created_at),finished=Date.parse(prior.finished_at),failed=Date.parse(failedAt);
        if(unadmittedBusy(prior)&&Number.isFinite(created)&&Number.isFinite(finished)&&created<=finished&&finished<=before){if(created<failed)throw Error('Closed failed package command predecessor unavailable');retain(prior);before=created;continue;}
        if(prior.status!=='closed'||prior.exit_signal!==null||!Number.isFinite(created)||!Number.isFinite(finished)||created>finished||finished>before)throw Error('Previous package workflow requires native reconciliation');
        if(successfulPaused||nativeInputCycle){
          if(!Number.isInteger(prior.exit_code)||!Number.isSafeInteger(prior.worker_pid)||prior.worker_pid<2||!prior.worker_birth)throw Error('Closed native package worker required');
          const nativeKey=prior.worker_pid+':'+prior.worker_birth;
          if(!closedNative.has(nativeKey)){
          if(Date.now()>deadline)throw Error('Native package history observation exceeded its time budget');
          const native=nativeProcessIdentity(prior.worker_pid);
          if(Date.now()>deadline)throw Error('Native package history observation exceeded its time budget');
          if(native.birth===prior.worker_birth)throw Error('Original native package worker remains live');
          if(native.birth===null){try{process.kill(prior.worker_pid,0);throw Error('Native package worker closure unavailable');}catch(error){if(error.code!=='ESRCH')throw error;}}
          closedNative.add(nativeKey);
          }
        }
        const source=sourceFor(prior.id);
        const legacy=!source&&prior.source_commit===failedSource&&!database.prepare('SELECT 1 FROM events WHERE owner=? AND attempt_id=? AND kind=? LIMIT 1').get(owner,prior.id,'target-metadata-only:'+targetId);
        const matched=source?source.source_commit===failedSource&&Number.isFinite(Date.parse(source.at))&&created<=Date.parse(source.at)&&Date.parse(source.at)<=failed:legacy;
        if(matched&&created<=failed&&failed<=finished){
          if(nativeInputCycle&&(!source||!Number.isInteger(prior.exit_code)||database.prepare("SELECT at FROM events WHERE owner=? AND attempt_id=? AND kind='workflow-closed' LIMIT 1").get(owner,prior.id)?.at!==prior.finished_at))throw Error('Closed exact native Host input predecessor required');
          if(successfulPaused&&(!source||prior.exit_code!==0||database.prepare("SELECT at FROM events WHERE owner=? AND attempt_id=? AND kind='workflow-closed' LIMIT 1").get(owner,prior.id)?.at!==prior.finished_at))throw Error('Successful native package workflow closure required');
          const reconciled=database.prepare("SELECT kind,source_commit,at FROM events WHERE owner=? AND attempt_id=? AND kind LIKE 'worker-native-reconciled:%'").all(owner,prior.id);
          if(reconciled.length>1||reconciled.some(row=>!/^worker-native-reconciled:[a-f0-9]{64}$/.test(row.kind)||row.source_commit!==failedSource||!Number.isFinite(Date.parse(row.at))||Date.parse(row.at)<finished))throw Error('Original native reconciliation event changed');
          return {...prior,target_id:targetId,target_source_commit:failedSource,target_source_observed_at:source?.at,
            target_source_evidence:source?'target-event':'legacy-source-and-failure-time',successor_source:current.requested_source,
            ...(reconciled.length?{native_command_closure_sha256:reconciled[0].kind.slice('worker-native-reconciled:'.length)}:{}),
            closed_predecessors:{count:closedCount,sha256:closedHash.digest('hex')}};
        }
        // Older naturally ordered attempts cannot contain this failure.
        if(created<failed)throw Error('Closed failed package command predecessor unavailable');
        retain(prior);before=created;
        }
      }
      throw Error('Closed failed package command predecessor unavailable');
      }
  return {
    observe(owner, { sourceCommit, observedAt = new Date().toISOString() }) {
      validatePackageOwner(owner); timestamp(observedAt);
      if (!commitPattern.test(sourceCommit || '')) throw Error('Complete observed source commit required');
      return transaction(() => {
        database.prepare('INSERT OR IGNORE INTO owners(owner) VALUES (?)').run(owner);
        const current = row(owner), previous = observation(current.observed_id);
        if (previous && observedAt < previous.observed_at) return previous;
        if (previous?.source_commit === sourceCommit) return previous;
        const id = Number(database.prepare('INSERT INTO observations(owner,source_commit,observed_at) VALUES (?,?,?)').run(owner,sourceCommit,observedAt).lastInsertRowid);
        const running = current.active_id ? attempt(current.active_id) : null;
        // A resumed workflow can admit an older frozen source than the HEAD
        // requested at dispatch. Once known, only its ACTUAL source is active.
        const sameActive = running && (running.source_commit ?? running.requested_source) === sourceCommit;
        if (current.pending_id != null) event(owner,current.active_id,'pending-coalesced',observation(current.pending_id).source_commit,observedAt);
        database.prepare('UPDATE owners SET observed_id = ?, pending_id = ? WHERE owner = ?').run(id,sameActive ? null : id,owner);
        event(owner,current.active_id,'source-observed',sourceCommit,observedAt);
        return observation(id);
      });
    },
    snapshot(owner) {
      const current = row(owner);
      const latest = database.prepare('SELECT * FROM attempts WHERE owner = ? ORDER BY rowid DESC LIMIT 1').get(owner) ?? null;
      return current ? { owner, observed: observation(current.observed_id), pending: observation(current.pending_id), active: current.active_id ? attempt(current.active_id) : null, latest, notBefore: current.not_before } : { owner, observed: null, pending: null, active: null, latest, notBefore: 0 };
    },
    begin(owner, coordinator = nativeProcessIdentity()) {
      validatePackageOwner(owner); identity(coordinator);
      return transaction(() => {
        database.prepare('INSERT OR IGNORE INTO owners(owner) VALUES (?)').run(owner);
        const current = row(owner);
        if (current.active_id) return null;
        const selected = observation(current.pending_id ?? current.observed_id), id = randomUUID(), at = new Date().toISOString();
        database.prepare('INSERT INTO attempts(id,owner,observation_id,requested_source,status,created_at,coordinator_pid,coordinator_birth) VALUES (?,?,?,?,?,?,?,?)').run(id,owner,selected?.id ?? null,selected?.source_commit ?? null,'starting',at,coordinator.pid,coordinator.birth);
        database.prepare('UPDATE owners SET active_id = ?, pending_id = NULL WHERE owner = ?').run(id,owner);
        event(owner,id,'worker-scheduled',selected?.source_commit ?? null,at);
        return attempt(id);
      });
    },
    launched(owner, id, worker) {
      identity(worker);
      return transaction(() => {
        validatePackageOwner(owner);
        const current = attempt(id);
        if (!current || current.owner !== owner) throw Error('Original worker launch required');
        // The child can acquire its lease before the parent's ps read returns.
        if (current.worker_pid === worker.pid && (current.worker_birth === null || current.worker_birth === worker.birth)) return;
        if (current.status !== 'starting' || current.worker_pid !== null || row(owner)?.active_id !== id) throw Error('Original worker launch required');
        database.prepare('UPDATE attempts SET worker_pid = ?, worker_birth = ? WHERE id = ?').run(worker.pid,worker.birth,id);
      });
    },
    /** Worker calls only AFTER acquiring its lane, before any workflow command. */
    attachWorker(owner, id, worker = nativeProcessIdentity()) {
      identity(worker);
      requireOwnedLane(stateDirectory,owner);
      return transaction(() => {
        const current = activeAttempt(owner,id);
        if (worker.pid !== process.pid || process.env.AGLIT_PACKAGE_CD_DISPATCH_ATTEMPT !== id || process.env.AGLIT_PACKAGE_CD_PACKAGE_OWNER !== owner) throw Error('Original worker process binding required');
        if (current.status !== 'starting' || current.worker_pid !== null && (current.worker_pid !== worker.pid || current.worker_birth !== null && worker.birth !== current.worker_birth)) throw Error('Original package worker required');
        database.prepare("UPDATE attempts SET status = 'running', worker_pid = ?, worker_birth = ? WHERE id = ?").run(worker.pid,worker.birth,id);
        event(owner,id,'worker-admitted',current.requested_source,new Date().toISOString());
      });
    },
    noteActive(owner, id, sourceCommit) {
      if (!commitPattern.test(sourceCommit || '')) throw Error('Complete active source commit required');
      return transaction(() => {
        const current = currentWorker(owner,id);
        if (current.status !== 'running') throw Error('Active package worker required');
        if (current.source_commit && current.source_commit !== sourceCommit) throw Error('Admitted package source cannot be replaced');
        if (!current.source_commit) {
          database.prepare('UPDATE attempts SET source_commit = ? WHERE id = ?').run(sourceCommit,id);
          event(owner,id,'source-admitted',sourceCommit,new Date().toISOString());
        }
        const currentOwner=row(owner),observed=observation(currentOwner.observed_id);
        let pending = observation(currentOwner.pending_id);
        if (pending?.source_commit === sourceCommit) {
          database.prepare('UPDATE owners SET pending_id = NULL WHERE owner = ?').run(owner);
          event(owner,id,'pending-admitted',sourceCommit,new Date().toISOString());
          pending=null;
        }
        // begin() consumed the requested pointer before the actual frozen SHA
        // was known. Restore the latest observed HEAD when this worker resumes
        // older work, without replacing an already newer pending observation.
        if (observed && observed.source_commit!==sourceCommit && (!pending || observed.observed_at>pending.observed_at || observed.observed_at===pending.observed_at && observed.id>pending.id)) {
          const at=new Date().toISOString();
          if (pending) event(owner,id,'pending-coalesced',pending.source_commit,at);
          database.prepare('UPDATE owners SET pending_id = ? WHERE owner = ?').run(observed.id,owner);
          event(owner,id,'pending-restored',observed.source_commit,at);
        }
      });
    },
    noteSource(owner, sourceCommit) { return this.noteActive(owner,process.env.AGLIT_PACKAGE_CD_DISPATCH_ATTEMPT,sourceCommit); },
    /** A resumed variant may differ from the package's first actual source.
     * Keep its positive source evidence without rewriting either package pin. */
    noteTargetSource(owner,id,targetId,sourceCommit) {
      if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(targetId||'') || !commitPattern.test(sourceCommit||'')) throw Error('Exact target source required');
      return transaction(()=>{
        const current=currentWorker(owner,id);
        if(current.status!=='running')throw Error('Active package worker required');
        const kind='target-source-admitted:'+targetId;
        if(database.prepare('SELECT 1 FROM events WHERE owner=? AND attempt_id=? AND kind=? LIMIT 1').get(owner,id,'target-metadata-only:'+targetId))throw Error('Metadata-only target cannot admit source work');
        const previous=database.prepare('SELECT source_commit FROM events WHERE owner=? AND attempt_id=? AND kind=? LIMIT 1').get(owner,id,kind);
        if(previous && previous.source_commit!==sourceCommit)throw Error('Admitted target source cannot be replaced');
        if(!previous)event(owner,id,kind,sourceCommit,new Date().toISOString());
      });
    },
    /** The caller tracks every preparation/recovery/release path for THIS
     * target. This positive no-work receipt is usable only after the entire
     * worker closes naturally; absence of target source evidence proves none. */
    noteTargetMetadataOnly(owner,id,targetId) {
      if(!/^[a-z0-9][a-z0-9-]{0,63}$/.test(targetId||''))throw Error('Exact metadata-only target required');
      return transaction(()=>{
        const current=currentWorker(owner,id);
        if(current.status!=='running')throw Error('Active package worker required');
        if(database.prepare('SELECT 1 FROM events WHERE owner=? AND attempt_id=? AND kind=? LIMIT 1').get(owner,id,'target-source-admitted:'+targetId))throw Error('Admitted target source cannot be metadata-only');
        const kind='target-metadata-only:'+targetId;
        if(!database.prepare('SELECT 1 FROM events WHERE owner=? AND attempt_id=? AND kind=? LIMIT 1').get(owner,id,kind))event(owner,id,kind,null,new Date().toISOString());
      });
    },
    /** A held run with zero command attempts may be prepared only by its new
     * package worker, after every native workflow overlapping that run closed. */
    assertUnstartedTarget(owner,id,targetId,createdAt,nextSource) {
      timestamp(createdAt);
      if(!/^[a-z0-9][a-z0-9-]{0,63}$/.test(targetId||'')||!commitPattern.test(nextSource||''))throw Error('Exact unstarted target required');
      const current=currentWorker(owner,id);
      if(current.status!=='running'||current.source_commit!==null||current.requested_source!==nextSource||
          database.prepare('SELECT 1 FROM events WHERE owner=? AND attempt_id=? AND kind=? LIMIT 1').get(owner,id,'target-source-admitted:'+targetId))throw Error('Unadmitted current package worker required');
      const prior=database.prepare('SELECT * FROM attempts WHERE owner=? AND rowid<(SELECT rowid FROM attempts WHERE id=?) AND (finished_at IS NULL OR finished_at>=?) ORDER BY rowid LIMIT 4097').all(owner,id,createdAt);
      if(prior.length>4096)throw Error('Bounded unstarted package history required');
      for(const item of prior){
        if(unadmittedBusy(item))continue;
        if(item.status!=='closed'||item.exit_signal!==null||!Number.isInteger(item.exit_code)||
            !Number.isSafeInteger(item.worker_pid)||item.worker_pid<2||!item.worker_birth||
            !Number.isFinite(Date.parse(item.created_at))||!Number.isFinite(Date.parse(item.finished_at))||
            item.created_at>item.finished_at||item.finished_at>current.created_at)throw Error('Previous native package work must close before preparation');
      }
      return{kind:'package-dispatch-unstarted-v1',owner,targetId,worker:{pid:current.worker_pid,birth:current.worker_birth},
        successorSource:nextSource,closedPredecessors:{count:prior.length,sha256:createHash('sha256').update(JSON.stringify(prior)).digest('hex')}};
    },
    /** A successor may cross only naturally closed metadata-only deferrals. A
     * held/interrupted workflow or any different admitted source is a barrier.
     * currentWorker proves this exact process still holds its OS package lane. */
    assertClosedPredecessor(owner,id,failedSource) {
      if (!commitPattern.test(failedSource||'')) throw Error('Exact failed package source required');
      const current=currentWorker(owner,id);
      if (current.status!=='running' || current.source_commit!==null || !commitPattern.test(current.requested_source||'') || current.requested_source===failedSource) throw Error('Unadmitted successor package worker required');
      const predecessors=database.prepare('SELECT * FROM attempts WHERE owner=? AND rowid<(SELECT rowid FROM attempts WHERE id=?) ORDER BY rowid DESC LIMIT 17').all(owner,id);
      const deferred=[];
      let before=Date.parse(current.created_at);
      if (!Number.isFinite(before)) throw Error('Original package dispatch timestamp required');
      for (const prior of predecessors) {
        const created=Date.parse(prior.created_at),finished=Date.parse(prior.finished_at);
        if(unadmittedBusy(prior) && Number.isFinite(created) && Number.isFinite(finished) && created<=finished && finished<=before && deferred.length<16){deferred.push(prior.id);before=created;continue;}
        if (prior.status!=='closed' || prior.exit_signal!==null || !Number.isFinite(created) || !Number.isFinite(finished) || created>finished || finished>before) throw Error('Previous package workflow requires native reconciliation');
        if (prior.source_commit===failedSource) return {...prior,successor_source:current.requested_source,metadata_predecessors:deferred};
        const metadataOnly=database.prepare("SELECT at FROM events WHERE owner=? AND attempt_id=? AND kind='workflow-metadata-only' LIMIT 1").get(owner,prior.id);
        if (prior.source_commit!==null || metadataOnly?.at!==prior.finished_at || deferred.length>=16) throw Error('Exact closed failed package predecessor required');
        deferred.push(prior.id);before=created;
      }
      throw Error('Closed failed package predecessor unavailable');
    },
    /** Ordinary cycles use exact per-target evidence when sibling variants
     * admitted different frozen sources. Missing historical evidence holds. */
    assertOrdinaryClosedPredecessor(owner,id,failedSource,targetId,failedAt) {
      return this.assertClosedTargetPredecessor(owner,id,failedSource,targetId,failedAt,true);
    },
    /** A new source follows a command that has finished in this package lane.
     * Intervening commands must also be closed. Their exit status never implies
     * that a provider operation succeeded, and no old command is replayed here. */
    assertClosedPreparationPredecessor(owner,id,preparedSource,targetId,requestedAt) {
      validatePackageOwner(owner);
      const requested=Date.parse(requestedAt),current=currentWorker(owner,id);
      if(!commitPattern.test(preparedSource||'')||!/^[a-z0-9][a-z0-9-]{0,63}$/.test(targetId||'')||!Number.isFinite(requested)||
          current.status!=='running'||!commitPattern.test(current.requested_source||'')||current.requested_source===preparedSource||current.source_commit!==null)
        throw Error('Exact unstarted preparation successor required');
      let before=Date.parse(current.created_at);
      const priorRows=database.prepare('SELECT * FROM attempts WHERE owner=? AND rowid<(SELECT rowid FROM attempts WHERE id=?) ORDER BY rowid DESC LIMIT 512').all(owner,id);
      const metadataPredecessors=[];
      for(const prior of priorRows){
        const created=Date.parse(prior.created_at),finished=Date.parse(prior.finished_at);
        const metadataOnly=database.prepare("SELECT at FROM events WHERE owner=? AND attempt_id=? AND kind='workflow-metadata-only' AND source_commit IS NULL LIMIT 1").get(owner,prior.id);
        const closedMetadata=prior.exit_code===1&&prior.source_commit===null&&metadataOnly?.at===prior.finished_at&&
          !database.prepare("SELECT 1 FROM events WHERE owner=? AND attempt_id=? AND (kind='source-admitted' OR kind LIKE 'target-source-admitted:%') LIMIT 1").get(owner,prior.id);
        if(prior.status!=='closed'||prior.exit_code!==0&&!closedMetadata||prior.exit_signal!==null||!Number.isFinite(created)||!Number.isFinite(finished)||created>finished||finished>before)
          throw Error('Previous package preparation requires native reconciliation');
        if(closedMetadata){metadataPredecessors.push(prior.id);before=created;continue;}
        if(created<=requested&&requested<=finished&&prior.requested_source===preparedSource&&prior.source_commit===null){
          if(database.prepare("SELECT 1 FROM events WHERE owner=? AND attempt_id=? AND kind=? LIMIT 1").get(owner,prior.id,'target-source-admitted:'+targetId))
            throw Error('Original preparation already admitted a package command');
          if(!Number.isSafeInteger(prior.worker_pid)||typeof prior.worker_birth!=='string'||nativeProcessIdentity(prior.worker_pid).birth===prior.worker_birth)
            throw Error('Original preparation worker closure is unconfirmed');
          return {...prior,target_id:targetId,preparation_source:preparedSource,successor_source:current.requested_source,metadata_predecessors:metadataPredecessors};
        }
        if(created<requested)break;
        before=created;
      }
      throw Error('Exact closed preparation worker unavailable');
    },
    // This is the real current worker under its original SQLite package lane,
    // before THIS target admits a source. It grants no historical FF evidence.
    assertCurrentTargetPreparation(owner,id,targetId,nextSource) {
      if(process.platform!=='darwin'||owner!=='host-app'||!/^[a-z0-9][a-z0-9-]{0,63}$/.test(targetId||'')||!commitPattern.test(nextSource||''))throw Error('Exact current Host preparation required');
      const current=currentWorker(owner,id),native=nativeProcessIdentity();
      if(current.status!=='running'||current.requested_source!==nextSource||!current.worker_birth||current.worker_pid!==native.pid||current.worker_birth!==native.birth||
          database.prepare('SELECT 1 FROM events WHERE owner=? AND attempt_id=? AND kind=? LIMIT 1').get(owner,id,'target-source-admitted:'+targetId))throw Error('Unadmitted current Host worker required');
      return{kind:'package-dispatch-current-host-preparation-v1',owner,targetId,attemptId:id,sourceCommit:nextSource,createdAt:current.created_at,
        worker:{pid:current.worker_pid,birth:current.worker_birth},coordinator:{pid:current.coordinator_pid,birth:current.coordinator_birth}};
    },
    assertClosedCommandPredecessor(owner,id,failedSource,targetId,failedAt) {
      return closedCommandPredecessor(owner,id,failedSource,targetId,failedAt);
    },
    assertClosedHostNativeInputPredecessor(owner,id,source,targetId,failedAt) {
      return closedCommandPredecessor(owner,id,source,targetId,failedAt,false,true);
    },
    // Successful publication may yield only after its package worker and every
    // intervening native workflow closed. Closed ticks retain their real source
    // events; they are never reclassified as metadata-only.
    assertSuccessfulPausedTarget(owner,id,source,targetId,completedAt) {
      return closedCommandPredecessor(owner,id,source,targetId,completedAt,true);
    },
    // Retained entry points can finish while the generic command runner rolls out.
    assertClosedPublicationPredecessor(owner,id,failedSource,targetId,failedAt) {
      return this.assertClosedCommandPredecessor(owner,id,failedSource,targetId,failedAt);
    },
    /** A completed stage can continue the same source under an explicitly
     * extended plan. The exact native lane and closed occurrence remain required. */
    assertClosedTargetPredecessor(owner,id,failedSource,targetId,failedAt,distinctSource=false) {
      if(typeof distinctSource!=='boolean')throw Error('Fixed package admission mode required');
      if (!commitPattern.test(failedSource||'') || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(targetId||'') || typeof failedAt!=='string' || !Number.isFinite(Date.parse(failedAt))) throw Error('Exact failed target occurrence required');
      const current=currentWorker(owner,id);
      if (current.status!=='running' || !commitPattern.test(current.requested_source||'') || distinctSource&&current.requested_source===failedSource) throw Error('Original package source admission required');
      const kind='target-source-admitted:'+targetId;
      const sourceFor=attemptId=>database.prepare('SELECT source_commit,at FROM events WHERE owner=? AND attempt_id=? AND kind=? LIMIT 1').get(owner,attemptId,kind);
      const admitted=sourceFor(id);
      if(admitted && admitted.source_commit!==(distinctSource?current.requested_source:failedSource))throw Error('Current target already admitted another source');
      const page=database.prepare('SELECT rowid AS history_sequence,* FROM attempts WHERE owner=? AND rowid<? ORDER BY rowid DESC LIMIT 64');
      let cursor=database.prepare('SELECT rowid AS history_sequence FROM attempts WHERE id=?').get(id)?.history_sequence;
      if(!Number.isSafeInteger(cursor)||cursor<1)throw Error('Original package history cursor required');
      const deferred=[];
      let before=Date.parse(current.created_at);
      if(!Number.isFinite(before))throw Error('Original package dispatch timestamp required');
      for(;;){
       const predecessors=page.all(owner,cursor);if(!predecessors.length)break;
       for(const {history_sequence,...prior} of predecessors){
        if(!Number.isSafeInteger(history_sequence)||history_sequence<1||history_sequence>=cursor||deferred.length>=1024)throw Error('Bounded original package history required');
        cursor=history_sequence;
        const created=Date.parse(prior.created_at),finished=Date.parse(prior.finished_at),failed=Date.parse(failedAt);
        if(unadmittedBusy(prior) && Number.isFinite(created) && Number.isFinite(finished) && created<=finished && finished<=before){if(created<failed)throw Error('Closed failed target predecessor unavailable');deferred.push(prior.id);before=created;continue;}
        if(prior.status!=='closed' || prior.exit_signal!==null || !Number.isFinite(created) || !Number.isFinite(finished) || created>finished || finished>before)throw Error('Previous package workflow requires native reconciliation');
        const source=sourceFor(prior.id);
        const matched=source ? source.source_commit===failedSource && Number.isFinite(Date.parse(source.at)) && created<=Date.parse(source.at) && Date.parse(source.at)<=failed : prior.source_commit===failedSource;
        if(matched && created<=failed && failed<=finished)return {...prior,target_id:targetId,target_source_commit:failedSource,target_source_observed_at:source?.at,
          target_source_evidence:source?'target-event':distinctSource?'legacy-source-and-failure-time':'legacy-source-and-completion-time',successor_source:current.requested_source,metadata_predecessors:deferred};
        const metadataOnly=database.prepare("SELECT at FROM events WHERE owner=? AND attempt_id=? AND kind='workflow-metadata-only' LIMIT 1").get(owner,prior.id);
        const targetMetadataOnly=database.prepare('SELECT at FROM events WHERE owner=? AND attempt_id=? AND kind=? LIMIT 1').get(owner,prior.id,'target-metadata-only:'+targetId);
        const targetIdle=targetMetadataOnly && Number.isFinite(Date.parse(targetMetadataOnly.at)) && created<=Date.parse(targetMetadataOnly.at) && Date.parse(targetMetadataOnly.at)<=finished;
        if(created<failed)throw Error('Closed failed target predecessor unavailable');
        if(source || !(targetIdle || prior.source_commit===null && metadataOnly?.at===prior.finished_at))throw Error('Exact closed failed target predecessor required');
        deferred.push(prior.id);before=created;
       }
      }
      throw Error('Closed failed target predecessor unavailable');
    },
    /** Call while holding the lane AFTER real command/finally completion. closed
     * describes custody only, never successful publication. held preserves an
     * uncertain native outcome and requires separate protected reconciliation. */
    complete(owner, id, { outcome = 'closed', delayMs = 0, metadataOnly = false } = {}) {
      if (!['closed','held'].includes(outcome) || typeof metadataOnly!=='boolean' || !Number.isSafeInteger(delayMs) || delayMs < 0 || delayMs > 3600000) throw Error('Invalid package completion');
      return transaction(() => {
        const current = currentWorker(owner,id);
        if (current.status !== 'running') throw Error('Admitted package worker completion required');
        if (outcome==='closed' && metadataOnly && current.source_commit!==null) throw Error('Admitted package source cannot be metadata-only');
        const at = new Date().toISOString();
        database.prepare('UPDATE attempts SET status = ?, finished_at = ? WHERE id = ?').run(outcome,at,id);
        if (outcome === 'closed') database.prepare('UPDATE owners SET active_id = NULL, not_before = ? WHERE owner = ?').run(Date.now()+delayMs,owner);
        event(owner,id,'workflow-'+outcome,current.source_commit,at);
        // The worker tracks ALL targets' preparation/release/recovery attempts;
        // absence of noteSource alone never proves this positive no-work fact.
        if (outcome==='closed' && metadataOnly) event(owner,id,'workflow-metadata-only',null,at);
      });
    },
    recordExit(owner, id, { exitCode = null, signal = null, spawnFailed = false, delayMs = 15000 } = {}) {
      validatePackageOwner(owner);
      if (exitCode !== null && !Number.isSafeInteger(exitCode) || signal !== null && !/^SIG[A-Z0-9]+$/.test(signal) || typeof spawnFailed !== 'boolean' || !Number.isSafeInteger(delayMs) || delayMs < 0 || delayMs > 3600000) throw Error('Invalid package worker exit');
      return transaction(() => {
        const current = attempt(id);
        if (!current || current.owner !== owner) throw Error('Original package exit required');
        database.prepare('UPDATE attempts SET exit_code = ?, exit_signal = ? WHERE id = ?').run(exitCode,signal,id);
        if (['closed','held'].includes(current.status)) return current.status;
        activeAttempt(owner,id);
        const unadmitted = current.status === 'starting' && (spawnFailed && current.worker_pid === null || exitCode === busyExitCode && signal === null);
        const phase = unadmitted ? (spawnFailed ? 'spawn-failed' : 'busy') : 'interrupted';
        const at = new Date().toISOString();
        database.prepare('UPDATE attempts SET status = ?, finished_at = ? WHERE id = ?').run(phase,at,id);
        if (unadmitted) {
          const currentOwner = row(owner);
          database.prepare('UPDATE owners SET active_id = NULL, pending_id = ?, not_before = ? WHERE owner = ?').run(currentOwner.pending_id ?? current.observation_id,Date.now()+delayMs,owner);
        }
        event(owner,id,'worker-'+phase,current.source_commit ?? current.requested_source,at);
        return phase;
      });
    },
    close() { database.close(); },
  };
}

/** Arguments select a configured canonical package; environment supplies only
 * an already-created private-journal attempt, never a command/path/source. */
function validatedWorkerBinding({ stateDirectory, owner, journal }) {
  validatePackageOwner(owner);
  requireOwnedLane(stateDirectory,owner);
  const attemptId = process.env.AGLIT_PACKAGE_CD_DISPATCH_ATTEMPT;
  if (!attemptPattern.test(attemptId || '') || process.env.AGLIT_PACKAGE_CD_PACKAGE_OWNER !== owner) throw Error('Package worker dispatch binding required');
  const ownJournal = journal ? null : createDispatchJournal(stateDirectory);
  try {
    const active = (journal || ownJournal).snapshot(owner).active, worker = nativeProcessIdentity();
    if (!active || active.id !== attemptId || active.status !== 'starting' || active.worker_pid !== null && (active.worker_pid !== worker.pid || active.worker_birth !== null && active.worker_birth !== worker.birth)) throw Error('Original package worker dispatch required');
    return { owner, attemptId, ...worker };
  } finally { ownJournal?.close(); }
}

/** One parent owns remote reports. Workers acquire their canonical package lane
 * in package-cd.cjs and must not publish remote reports. tick does not await any
 * live worker: a slow signing/upload workflow cannot delay other package polls. */
function createPackageDispatcher({ configPath, scriptPath, stateDirectory, targets, publish = async () => {}, observe = async () => {}, admit = async (_owner,configured) => configured.map(target=>target.id), onExit = async () => {}, onError = () => {}, workerEnv = baseEnv => baseEnv, workerArgs = [], intervalMs = 60000 }) {
  if (!path.isAbsolute(configPath || '') || !path.isAbsolute(scriptPath || '') || !Array.isArray(targets) || targets.length < 1 || targets.length > 32 || !Number.isSafeInteger(intervalMs) || intervalMs < 1000 || intervalMs > 3600000) throw Error('Invalid package dispatcher configuration');
  for (const callback of [publish,observe,admit,onExit,onError,workerEnv]) if (typeof callback !== 'function') throw Error('Package dispatcher callback required');
  const packageOwners = [...new Set(targets.map(canonicalPackageOwner))];
  if (!Array.isArray(workerArgs) || workerArgs.length > 4 || workerArgs.length % 2) throw Error('Invalid package worker selectors');
  const selectorFlags = new Set(), selectorIds = new Set();
  for (let index = 0; index < workerArgs.length; index += 2) {
    const flag = workerArgs[index], id = workerArgs[index+1];
    if(flag==='--prepare-unstarted-build'){
      if(selectorFlags.has(flag)||typeof id!=='string'||!path.isAbsolute(id)||path.resolve(id)!==id||/[\x00-\x1f\x7f]/.test(id))throw Error('Private unstarted-build request path required');
      selectorFlags.add(flag);continue;
    }
    if (!['--target','--retry'].includes(flag) || selectorFlags.has(flag) || typeof id !== 'string' || !targets.some(target => target.id === id)) throw Error('Configured package worker selector required');
    selectorFlags.add(flag); selectorIds.add(id);
  }
  if(selectorFlags.has('--prepare-unstarted-build')&&(!selectorFlags.has('--target')||selectorFlags.has('--retry')))throw Error('Unstarted preparation requires one configured target');
  if (selectorIds.size > 1 || selectorIds.size && packageOwners.some(owner => !targets.some(target => selectorIds.has(target.id) && canonicalPackageOwner(target) === owner))) throw Error('Package worker selectors must share one configured owner');
  workerArgs = [...workerArgs];
  const journal = createDispatchJournal(stateDirectory), coordinator = nativeProcessIdentity();
  const inFlight = new Map(), lastStart = new Map(), admissionDeferred = new Map();
  let stopping = false, timer, pendingTick, closed = false;
  const reportError = kind => { try { onError(kind); } catch { /* Never turn an observation into release replay. */ } };
  async function startWorker(owner,selectedArgs) {
    const record = journal.begin(owner,coordinator);
    if (!record) return;
    lastStart.set(owner,Date.now());
    let child, settled = false, resolveDone;
    const done = new Promise(resolve => { resolveDone = resolve; });
    const worker = { record, child: null, done };
    inFlight.set(owner,worker);
    const finish = async (code, signal, spawnFailed = false) => {
      if (settled) return;
      settled = true;
      try {
        const outcome = journal.recordExit(owner,record.id,{exitCode:code,signal,spawnFailed,delayMs:intervalMs});
        await onExit({owner,attemptId:record.id,exitCode:code,signal,outcome});
      } catch { reportError('worker-exit-unconfirmed'); }
      finally {
        inFlight.delete(owner);
        try { await publish(journal); } catch { reportError('report-unavailable'); }
        resolveDone();
      }
    };
    try {
      const environment = workerEnv({...process.env});
      if (!environment || typeof environment !== 'object' || Array.isArray(environment) || Object.entries(environment).some(([key,value]) => !key || /[=\0]/.test(key) || value !== undefined && (typeof value !== 'string' || value.includes('\0')))) throw Error('Invalid package worker environment');
      child = spawn(process.execPath,[scriptPath,'--config',configPath,'--package-worker',owner,...selectedArgs],{
        stdio:'inherit',shell:false,windowsHide:true,
        env:{...environment,NX_DAEMON:'false',AGLIT_PACKAGE_CD_DISPATCH_ATTEMPT:record.id,AGLIT_PACKAGE_CD_PACKAGE_OWNER:owner},
      });
      worker.child = child;
      child.once('error',() => { void finish(null,null,true); });
      child.once('close',(code,signal) => { void finish(code,signal); });
      if (child.pid) journal.launched(owner,record.id,nativeProcessIdentity(child.pid));
    } catch {
      // If a child exists, preserve its custody and await close; no guessed kill.
      if (child?.pid) reportError('worker-launch-metadata-unavailable');
      else await finish(null,null,true);
    }
  }
  async function cycle() {
    if (stopping || closed) return;
    try { await observe(journal,packageOwners); } catch { reportError('source-observation-unavailable'); }
    if (stopping || closed) return;
    await Promise.all(packageOwners.map(async owner=>{
      if (stopping || inFlight.has(owner)) return;
      const current = journal.snapshot(owner);
      if (current.active || current.notBefore > Date.now()) return;
      if (!current.pending && Date.now()-(lastStart.get(owner) || 0) < intervalMs) return;
      const configured=targets.filter(target=>canonicalPackageOwner(target)===owner);
      let selected;
      try{selected=await admit(owner,configured,current);}catch{
        admissionDeferred.set(owner,{pending:current.pending?.id??null,observed:current.observed?.id??null});
        reportError('package-admission-unavailable');return;
      }
      if(selected===false || Array.isArray(selected)&&selected.length===0){
        // A finite coordinator pass can release its shared heavy reservation
        // while the durable latest observation remains for the next poll. This
        // says only that no worker was admitted, never that native work closed.
        admissionDeferred.set(owner,{pending:current.pending?.id??null,observed:current.observed?.id??null});return;
      }
      admissionDeferred.delete(owner);
      if(!Array.isArray(selected)||new Set(selected).size!==selected.length||selected.some(id=>!configured.some(target=>target.id===id))||selected.length!==configured.length&&selected.length!==1){reportError('package-admission-unavailable');return;}
      let selectedArgs=workerArgs;
      if(selected.length!==configured.length){
        const staticSelection=workerArgs.indexOf('--target'),staticRetry=workerArgs.indexOf('--retry');
        if(staticSelection!==-1&&workerArgs[staticSelection+1]!==selected[0]||staticRetry!==-1&&workerArgs[staticRetry+1]!==selected[0]){reportError('package-admission-unavailable');return;}
        if(staticSelection===-1)selectedArgs=[...workerArgs,'--target',selected[0]];
      }
      // Eligibility may await a bounded external review read. Recheck before
      // allocating any attempt; draining never starts a newly eligible worker.
      if(stopping||closed||inFlight.has(owner)||journal.snapshot(owner).active)return;
      await startWorker(owner,selectedArgs);
    }));
    try { await publish(journal); } catch { reportError('report-unavailable'); }
  }
  function tick() {
    if (closed) throw Error('Package dispatcher is closed');
    if (!pendingTick) pendingTick = cycle().finally(() => { pendingTick = undefined; });
    return pendingTick;
  }
  function hasWork() {
    if (inFlight.size) return true;
    return packageOwners.some(owner => {
      const current = journal.snapshot(owner);
      if (current.active) return ['starting','running','held','interrupted'].includes(current.active.status);
      const deferred=admissionDeferred.get(owner);
      if(deferred&&deferred.pending===(current.pending?.id??null)&&deferred.observed===(current.observed?.id??null))return false;
      return current.pending !== null || current.latest?.status === 'busy';
    });
  }
  function hasUnclosedWork() {
    return packageOwners.some(owner => {
      const active = journal.snapshot(owner).active;
      return active && ['starting','running','held','interrupted'].includes(active.status);
    });
  }
  return {
    journal,
    tick,
    hasWork,
    hasUnclosedWork,
    get settled() { return !hasWork(); },
    start() {
      if (stopping || closed) throw Error('Package dispatcher is draining');
      if (!timer) timer = setInterval(() => { void tick().catch(() => reportError('dispatch-observation-unavailable')); },intervalMs);
      return tick();
    },
    activeOwners() { return [...inFlight.keys()]; },
    /** Keep the real reservation until every admitted workflow has a durable
     * closure. A lost parent/child or held native outcome is not permission to
     * release custody. Protected reconciliation must settle that exact record;
     * this wait never infers closure from PID absence or signals any process. */
    async drain() {
      if (closed) return;
      stopping = true;
      if (timer) { clearInterval(timer); timer = undefined; }
      await pendingTick;
      while (inFlight.size || hasUnclosedWork()) {
        const owned = [...inFlight.values()].map(worker => worker.done);
        const interval = new Promise(resolve => setTimeout(resolve,1000));
        if (owned.length) await Promise.race([Promise.all(owned),interval]);
        else await interval;
      }
    },
    async close() {
      if (closed) return;
      stopping = true;
      if (timer) { clearInterval(timer); timer = undefined; }
      await pendingTick;
      if (inFlight.size || hasUnclosedWork()) throw Error('Drain or reconcile unclosed package workflows before close');
      journal.close(); closed = true;
    },
  };
}
module.exports = { busyExitCode, canonicalPackageOwner, validatePackageOwner, acquirePackageLane, nativeProcessIdentity, createDispatchJournal, validatedWorkerBinding, createPackageDispatcher };
