'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { execFileSync, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const exec = promisify(execFile);
const { DatabaseSync } = require('node:sqlite');
const { parsePackageCdBuildRequest, parsePackageCdBuildStatus, parseRetainedFailure, parsePackageCdRecoveryRequest } = require('../src/package-cd-report.cjs');
const storage = require('./package-cd-storage.cjs');
const git = (directory, args) => execFileSync('git', args, {cwd:directory,encoding:'utf8',timeout:60000,maxBuffer:8*1024*1024,stdio:['ignore','pipe','pipe'],env:{...process.env,GIT_TERMINAL_PROMPT:'0'}}).trim();
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const originalFile = (config, target) => path.join(config.stateDirectory, target.id + '.json');
const productionPlan = stages => JSON.stringify(stages) === JSON.stringify(['default']) || JSON.stringify(stages) === JSON.stringify(['default','verify-production']);
function supported(config, target) {
  return process.platform === 'darwin' && config.branch === 'master' && config.report?.key === 'package-cd:agle' &&
    (!target.platform || target.platform === 'darwin') &&
    (target.package === 'packages/desktop-app' && (target.buildScript ?? 'build') === 'build' && JSON.stringify(target.stages) === JSON.stringify(['canary','verify-canary','default','verify-production']) ||
      target.package === 'packages/public-api' && ['build','build:raw'].includes(target.buildScript ?? 'build') && productionPlan(target.stages) ||
      target.id === 'web-app' && target.package === 'packages/web-app' && (target.buildScript ?? 'build') === 'build' && productionPlan(target.stages));
}
function privateDirectory(directory) {
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink() || fs.realpathSync(directory) !== path.resolve(directory) || stat.uid !== process.getuid() || stat.mode & 0o077) throw Error('Private build intent state required');
}
function ownedRepository(directory) {
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink() || fs.realpathSync(directory) !== path.resolve(directory) || stat.uid !== process.getuid() || stat.mode & 0o022) throw Error('Original source repository custody unavailable');
}
function durableRepository(target) {
  const common = git(target.directory, ['rev-parse','--path-format=absolute','--git-common-dir']);
  if (path.basename(common) !== '.git' || /\/release-tooling\/runner-[a-f0-9]{40}\/source\/\.git$/.test(common)) throw Error('Durable original source repository required');
  const directory = path.dirname(common);
  ownedRepository(directory); ownedRepository(common);
  if (git(directory, ['rev-parse','--show-toplevel']) !== directory || git(directory, ['rev-parse','--path-format=absolute','--git-common-dir']) !== common) throw Error('Original repository binding changed');
  const origin = git(directory, ['remote','get-url','origin']);
  if (!['https://github.com/Aglit-AI/monorepo.git','git@github.com:Aglit-AI/monorepo.git','ssh://git@github.com/Aglit-AI/monorepo.git'].includes(origin)) throw Error('Original repository origin unavailable');
  return {directory, origin};
}
async function observeMaster(config, target) {
  if (!supported(config, target)) return undefined;
  try {
    if (target.package === 'packages/web-app') {
      const state = JSON.parse(originalBytes(config,target));
      if (!['attention','build-failed'].includes(state.phase) || !['build','default'].includes(state.stage) || state.failureCommandClosed !== true) return undefined;
    }
    const {directory} = durableRepository(target);
    const {stdout} = await exec('git', ['ls-remote','--exit-code','origin','refs/heads/master'], {cwd:directory,encoding:'utf8',timeout:15000,maxBuffer:1024,env:{...process.env,GIT_TERMINAL_PROMPT:'0'}});
    const output = stdout.trim();
    const match = /^([a-f0-9]{40})\trefs\/heads\/master$/.exec(output);
    return match ? {sourceCommit:match[1],checkedAt:new Date().toISOString()} : undefined;
  } catch { return undefined; }
}
function paths(config, target, request) {
  const root = path.join(config.stateDirectory, 'build-attempts', target.id, request.requestId);
  return {root, directory:path.join(root,'source'), stateFile:path.join(root,'state.json')};
}
// A superseded intent is terminal; only the separate automatic queue continues
// in its isolated checkout, with the retained failure still untouched.
const continuesQueue = record => Boolean(record && ['active','completed','superseded'].includes(record.status));
function status(record) {
  const request = parsePackageCdBuildRequest(record.request_bytes);
  if(record.status === 'superseded' && record.reason !== 'source-changed')throw Error('Invalid superseded build outcome');
  return parsePackageCdBuildStatus({requestId:request.requestId,status:record.status === 'superseded' ? 'blocked' : record.status,sourceCommit:request.buildSourceCommit,requestedAt:request.requestedAt,...(record.reason ? {reason:record.reason} : {})});
}

function privateStateBytes(file) {
  const before=fs.lstatSync(file);
  if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.uid!==process.getuid()||before.mode&0o077||before.size>1048576||fs.realpathSync(file)!==file)throw Error('Retained state custody unavailable');
  const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
  try {
    const held=fs.fstatSync(fd),bytes=Buffer.alloc(before.size+1),length=fs.readSync(fd,bytes,0,bytes.length,0),after=fs.lstatSync(file),last=fs.fstatSync(fd);
    if(['dev','ino','size','mode','uid','nlink','mtimeMs','ctimeMs'].some(key=>before[key]!==held[key]||held[key]!==after[key]||held[key]!==last[key])||length!==before.size)throw Error('Retained state changed');
    return bytes.subarray(0,length);
  } finally {fs.closeSync(fd);}
}
const originalBytes = (config,target) => privateStateBytes(originalFile(config,target));
function retainedFiles(target) {
  const names=[target.package+'/package.json',...(target.package === 'packages/desktop-app' ? ['.deploy-state/desktop-app-package.json'] : []),
    ...(target.package === 'packages/web-app' ? ['dist/index.html','dist/release.json','dist-app/index.html','dist-app/release.json'].map(name=>target.package+'/'+name) : [])];
  return JSON.stringify(names.map(name=>{
    const file=path.join(target.directory,name);
    let before;
    try { before=fs.lstatSync(file); } catch (error) { if(error.code==='ENOENT')return {name,absent:true}; throw error; }
    if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.uid!==process.getuid()||before.mode&0o022||before.size>1048576||fs.realpathSync(file)!==file)throw Error('Retained receipt custody unavailable');
    const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
    try {
      const held=fs.fstatSync(fd),bytes=Buffer.alloc(before.size+1),length=fs.readSync(fd,bytes,0,bytes.length,0),after=fs.lstatSync(file),last=fs.fstatSync(fd);
      const keys=['dev','ino','size','mode','uid','nlink','mtimeMs','ctimeMs'];
      if(length!==before.size||keys.some(key=>before[key]!==held[key]||held[key]!==after[key]||held[key]!==last[key]))throw Error('Retained receipt changed');
      return {name,sha256:digest(bytes.subarray(0,length)),...Object.fromEntries(keys.map(key=>[key,held[key]]))};
    } finally {fs.closeSync(fd);}
  }));
}
/** One separate occurrence per logical target. No original state or checkout is
 * replaced. Its package lane owns mutations; other lanes read committed rows. */
function createBuildJournal(stateDirectory, readOnly = false) {
  if (readOnly && !fs.existsSync(stateDirectory)) return undefined;
  privateDirectory(stateDirectory);
  const file = path.join(stateDirectory,'build-current.sqlite');
  if (readOnly) { try { fs.lstatSync(file); } catch (error) { if (error.code === 'ENOENT') return undefined; throw error; } }
  else { try { fs.closeSync(fs.openSync(file,'wx',0o600)); } catch (error) { if (error.code !== 'EEXIST') throw error; } }
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.uid !== process.getuid() || stat.mode & 0o077 || fs.realpathSync(file) !== file) throw Error('Private build intent journal required');
  const database = new DatabaseSync(file,{readOnly});
  database.exec('PRAGMA busy_timeout=3000');
  try { if (!readOnly) database.exec(`PRAGMA synchronous=FULL; BEGIN IMMEDIATE;
    CREATE TABLE IF NOT EXISTS attempts (target_id TEXT PRIMARY KEY, request_id TEXT NOT NULL UNIQUE, request_bytes TEXT NOT NULL, signature TEXT NOT NULL, original_digest TEXT NOT NULL, retained_files TEXT NOT NULL, retained_failure TEXT NOT NULL, status TEXT NOT NULL, reason TEXT);
    CREATE TABLE IF NOT EXISTS attempt_events (sequence INTEGER PRIMARY KEY, target_id TEXT NOT NULL, occurred_at TEXT NOT NULL, kind TEXT NOT NULL, record_bytes TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS attempt_events_target_kind ON attempt_events(target_id,kind,sequence);
    CREATE TABLE IF NOT EXISTS execution_sources (target_id TEXT PRIMARY KEY, source_commit TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS execution_generations (request_id TEXT PRIMARY KEY, target_id TEXT NOT NULL, source_commit TEXT);
    INSERT OR IGNORE INTO execution_generations(request_id,target_id,source_commit) SELECT a.request_id,a.target_id,e.source_commit FROM attempts a LEFT JOIN execution_sources e ON e.target_id=a.target_id;
    COMMIT;`); }
  catch(error) { try { database.exec('ROLLBACK'); } catch {} database.close();throw error; }
  const get = database.prepare('SELECT * FROM attempts WHERE target_id = ?');
  const executionSource = readOnly && !database.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='execution_sources'").get() ? undefined : database.prepare('SELECT source_commit FROM execution_sources WHERE target_id = ?');
  const generation = database.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='execution_generations'").get() ? database.prepare('SELECT target_id,source_commit FROM execution_generations WHERE request_id = ?') : undefined;
  const record = id => {
    const value = get.get(id);
    if (!value) return value;
    const selected = generation?.get(value.request_id);
    if (selected && selected.target_id !== id) throw Error('Original build generation binding required');
    return {...value, execution_source:selected ? selected.source_commit ?? undefined : executionSource?.get(id)?.source_commit};
  };
  const transaction = action => {
    database.exec('BEGIN IMMEDIATE');
    try { const result=action();database.exec('COMMIT');return result; }
    catch(error) { database.exec('ROLLBACK');throw error; }
  };
  return {
    get: record,
    claim(request, signature, bytes, files, failure) {
      return transaction(()=>{
        database.prepare('INSERT INTO attempts VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)').run(request.targetId,request.requestId,JSON.stringify(request),signature,digest(bytes),files,JSON.stringify(failure),'preparing');
        database.prepare('INSERT INTO execution_generations VALUES (?, ?, NULL)').run(request.requestId,request.targetId);
        return record(request.targetId);
      });
    },
    prepareAgain(request, signature, bytes, files, failure) {
      const previous=get.get(request.targetId);
      if (!previous || previous.request_id!==request.requestId || previous.status!=='blocked' || previous.reason!=='native-work-active') throw Error('Original queued build unavailable');
      database.exec('BEGIN IMMEDIATE');
      try {
        database.prepare('INSERT INTO attempt_events (target_id,occurred_at,kind,record_bytes) VALUES (?,?,?,?)').run(request.targetId,new Date().toISOString(),'requeue-unstarted-path-observation',JSON.stringify(previous));
        database.prepare("UPDATE attempts SET signature=?,original_digest=?,retained_files=?,retained_failure=?,status='preparing',reason=NULL WHERE target_id=?").run(signature,digest(bytes),files,JSON.stringify(failure),request.targetId);
        database.exec('COMMIT');
      } catch(error) { database.exec('ROLLBACK'); throw error; }
    },
    operatorRequest(targetId) {
      const current=record(targetId);
      if (!current) throw Error('Original build intent required');
      const latest=database.prepare('SELECT sequence,record_bytes FROM attempt_events WHERE target_id=? AND kind=? ORDER BY sequence DESC LIMIT 1');
      const last=['closed-build-successor','closed-publication-successor'].map(kind=>latest.get(targetId,kind)).filter(Boolean).sort((a,b)=>b.sequence-a.sequence)[0];
      const previous=last && JSON.parse(last.record_bytes);
      if (previous && previous.successorRequestId!==current.request_id) throw Error('Original build successor grant chain changed');
      return parsePackageCdBuildRequest(previous ? JSON.stringify(previous.operatorRequest) : current.request_bytes);
    },
    successor(previous,request,archive,assertUnchanged) {
      return transaction(()=>{
        if (JSON.stringify(record(request.targetId))!==JSON.stringify(previous) || previous.status!=='active' || request.requestId===previous.request_id) throw Error('Original failed build changed before successor admission');
        assertUnchanged();
        database.prepare('INSERT INTO attempt_events (target_id,occurred_at,kind,record_bytes) VALUES (?,?,?,?)').run(request.targetId,new Date().toISOString(),'closed-build-successor',JSON.stringify({...archive,record:previous,executionSource:previous.execution_source,successorRequestId:request.requestId}));
        database.prepare("UPDATE attempts SET request_id=?,request_bytes=?,status='preparing',reason=NULL WHERE target_id=?").run(request.requestId,JSON.stringify(request),request.targetId);
        database.prepare('INSERT INTO execution_generations VALUES (?, ?, NULL)').run(request.requestId,request.targetId);
        return record(request.targetId);
      });
    },
    publicationSuccessor(previous,request,signature,archive,assertUnchanged) {
      return transaction(()=>{
        if(JSON.stringify(record(request.targetId))!==JSON.stringify(previous) || previous.status!=='completed' || request.requestId===previous.request_id)throw Error('Original closed publication changed before successor admission');
        assertUnchanged();
        if(JSON.stringify(this.completedStagePlan(request.targetId)??null)!==JSON.stringify(archive.completedStagePlan))throw Error('Original stage-plan archive changed');
        database.prepare('INSERT INTO attempt_events (target_id,occurred_at,kind,record_bytes) VALUES (?,?,?,?)').run(request.targetId,new Date().toISOString(),'closed-publication-successor',JSON.stringify({...archive,record:previous,executionSource:previous.execution_source,successorRequestId:request.requestId}));
        database.prepare("UPDATE attempts SET request_id=?,request_bytes=?,signature=?,status='preparing',reason=NULL WHERE target_id=?").run(request.requestId,JSON.stringify(request),signature,request.targetId);
        database.prepare('INSERT INTO execution_generations VALUES (?, ?, NULL)').run(request.requestId,request.targetId);
        return record(request.targetId);
      });
    },
    completedStagePlan(targetId) {
      const saved=database.prepare("SELECT record_bytes FROM attempt_events WHERE target_id=? AND kind='completed-stage-plan-adopted' ORDER BY sequence DESC LIMIT 1").get(targetId);
      const event=saved && JSON.parse(saved.record_bytes);
      return event?.requestId===record(targetId)?.request_id?event:undefined;
    },
    adoptStagePlan(previous,event,assertUnchanged) {
      return transaction(()=>{
        if(JSON.stringify(record(previous.target_id))!==JSON.stringify(previous) || previous.status!=='completed' || this.completedStagePlan(previous.target_id))throw Error('Original completed build plan changed');
        assertUnchanged();
        database.prepare('INSERT INTO attempt_events (target_id,occurred_at,kind,record_bytes) VALUES (?,?,?,?)').run(previous.target_id,new Date().toISOString(),'completed-stage-plan-adopted',JSON.stringify(event));
      });
    },
    selectSource(targetId, sourceCommit,requestId) {
      if (!/^[a-f0-9]{40}$/.test(sourceCommit)) throw Error('Integrated execution source required');
      const current=record(targetId);
      if (!current || requestId && current.request_id!==requestId || current.execution_source && current.execution_source!==sourceCommit) throw Error('Build generation source cannot be replaced');
      database.prepare('UPDATE execution_generations SET source_commit=? WHERE request_id=? AND target_id=? AND source_commit IS NULL').run(sourceCommit,current.request_id,targetId);
    },
    finish(targetId, phase, reason,requestId) {
      if (requestId && record(targetId)?.request_id!==requestId) throw Error('Original build generation required');
      database.prepare('UPDATE attempts SET status = ?, reason = ? WHERE target_id = ?').run(phase,reason ?? null,targetId);
    },
    supersede(targetId, requestId) {
      const changed=database.prepare("UPDATE attempts SET status = 'superseded', reason = 'source-changed' WHERE target_id = ? AND request_id = ? AND status = 'active'").run(targetId,requestId);
      if(changed.changes !== 1)throw Error('Original active build intent changed before supersession');
    },

    close() { database.close(); },
  };
}
function context(config, target, journal) {
  const record = journal?.get(target.id);
  if (!record) return {target, stateFile:originalFile(config,target)};
  const request = parsePackageCdBuildRequest(record.request_bytes);
  if (!request || request.targetId !== target.id) throw Error('Original new-build binding unavailable');
  const attempt = paths(config,target,request);
  return {target:continuesQueue(record) ? {...target,directory:attempt.directory,...(target.package === 'packages/public-api' ? {buildScript:'build'} : {})} : target,
    stateFile:continuesQueue(record) ? attempt.stateFile : originalFile(config,target), record, request,
    buildCurrent:{...status(record),sourceCommit:record.execution_source || request.buildSourceCommit}, retainedFailure:parseRetainedFailure(JSON.parse(record.retained_failure)),
    executionSource:record.execution_source || request.buildSourceCommit};

}
function writeExclusive(file, value) {
  const fd = fs.openSync(file,'wx',0o600);
  try { fs.writeFileSync(fd,JSON.stringify(value,null,2)+'\n'); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
// Only committed workspace manifests/configured inputs define the source
// closure. No include, path, branch or command is transported by an operator.
function includes(directory, source, target) {
  const files = git(directory,['ls-tree','-r','--name-only',source,'--','packages']).split('\n').filter(file => /^packages\/(?:[^/]+|sdk\/typescript)\/package\.json$/.test(file));
  const packages = new Map(files.map(file => {const pkg=JSON.parse(git(directory,['show',source+':'+file]));return [pkg.name,{directory:path.posix.dirname(file),pkg}];}));
  const selected = new Set(), visit = entry => {
    if (!entry || selected.has(entry.directory)) return;
    selected.add(entry.directory);
    for (const [name,version] of Object.entries({...entry.pkg.dependencies,...entry.pkg.devDependencies,...entry.pkg.optionalDependencies,...entry.pkg.peerDependencies})) {
      if (typeof version === 'string' && version.startsWith('workspace:')) { if (!packages.has(name)) throw Error('Workspace source closure unavailable'); visit(packages.get(name)); }
    }
  };
  visit([...packages.values()].find(entry => entry.directory === target.package));
  if (!selected.has(target.package)) throw Error('Package source closure unavailable');
  const fixed = ['scripts','patches','assets/icons','skills/aglit-product-architecture','packages/pipeline-app','packages/chrome-extension','packages/desktop-app','packages/host-app','packages/host-setup-shared','packages/web-app/public'];
  for (const name of fixed) visit([...packages.values()].find(entry=>entry.directory===name));
  // Desktop's shared Host Electron imports require these committed leaves,
  // without materializing Host renderer, factory or native build outputs.
  const desktopHostInputs = target.package === 'packages/desktop-app' ? [
    'packages/host-app/src/managed-viewer-route-policy.ts',
    'packages/host-app/schema/customer-windows-guest-credential-policy.schema.json',
  ] : [];
  for (const name of desktopHostInputs) {
    if (!/^100644 blob [a-f0-9]{40}\t/.test(git(directory,['ls-tree',source,'--',name]))) throw Error('Desktop shared Host source closure unavailable');
  }
  // All workspace manifests keep filtered frozen-lockfile resolution complete;
  // their unselected executable sources/dependencies are not materialized.
  return [...new Set([...selected,...files,...fixed,...desktopHostInputs,...(target.inputs || [])])].filter(name => git(directory,['ls-tree',source,'--',name]));
}
async function admitBuild({config,target,request,journal,signature,recoveryJournal,readState,publish,sourceCommit}) {
  request = parsePackageCdBuildRequest(JSON.stringify(request));
  if (!request) return;
  const existing=journal.get(target.id), attempt=paths(config,target,request);
  // Earlier controllers permanently blocked an untouched request when Nx or an
  // editor referenced its retained checkout. Preserve that decision in history,
  // and only requeue when no source preparation or build state ever existed.
  const requeue=existing?.status==='blocked' && existing.reason==='native-work-active' && existing.request_id===request.requestId &&
    existing.request_bytes===JSON.stringify(request) && !fs.existsSync(attempt.root);
  if (existing && !requeue) return;
  const bytes = originalBytes(config,target), state = JSON.parse(bytes);
  let reason;
  if (!supported(config,target) || request.targetId !== target.id || !['attention','build-failed'].includes(state.phase) || state.sha !== request.sourceCommit || state.stage !== request.stage || state.failedAt !== request.failedAt) reason='stale-state';
  else if (target.package === 'packages/web-app' && (state.failureCommandClosed !== true || !['build','default'].includes(state.stage))) reason='reconciliation-unavailable';
  else if (recoveryJournal.unresolved(target.id) || recoveryJournal.deferred(target.id)) reason='interrupted';
  const observed = !reason && await observeMaster(config,target);
  if (!reason && !observed) return;
  // A newer intent/head can arrive after this package worker was dispatched.
  // Leave it unclaimed for the next occurrence instead of poisoning it with
  // this worker's older immutable source selection.
  if (!reason && sourceCommit && sourceCommit !== observed.sourceCommit) return;
  if (!reason && git(target.directory,['rev-parse','HEAD']) !== request.sourceCommit) reason='source-changed';
  const retained = parseRetainedFailure({sourceCommit:request.sourceCommit,stage:request.stage,failedAt:request.failedAt,phase:state.phase,completedStages:state.completedStages || []});
  const files=retainedFiles(target);
  if (requeue) journal.prepareAgain(request,signature,bytes,files,retained);
  else journal.claim(request,signature,bytes,files,retained);
  await publish();
  if (reason) { journal.finish(target.id,'blocked',reason); return; }
  return prepareClaimedBuild({config,target,request,journal,bytes,files,observed,sourceCommit,readState});
}
// Both operator admission and an archived closed-build successor enter through
// the same durable preparing claim, object admission and worktree preparation.
async function prepareClaimedBuild({config,target,request,journal,bytes,files,observed,sourceCommit,readState,predecessorSource,assertAdmission,assertPreparedSource}) {
  const attempt=paths(config,target,request);
  const assertClaim=()=>{
    const current=journal.get(target.id);
    if (current?.request_id!==request.requestId || current.status!=='preparing') throw Error('Original preparing generation required');
    assertAdmission?.();
  };
  try {
    assertClaim();
    const repository = durableRepository(target);
    // Fetch only objects; no original refs, FETCH_HEAD, index, HEAD or files move.
    const capacity=storage.configuration(target.directory,config.stateDirectory);
    const executionSource=sourceCommit||observed.sourceCommit;
    if(!/^[a-f0-9]{40}$/.test(executionSource))throw Error('Complete integrated package source required');
    await storage.run('git',['fetch','--no-tags','--no-auto-maintenance','--no-recurse-submodules','--no-write-fetch-head','origin',request.buildSourceCommit,observed.sourceCommit,executionSource],{cwd:repository.directory,stdio:'ignore',shell:false,env:{...process.env,GIT_TERMINAL_PROMPT:'0'}},capacity,assertClaim);
    for (const [ancestor,descendant] of [[request.sourceCommit,request.buildSourceCommit],[request.buildSourceCommit,executionSource],[executionSource,observed.sourceCommit],...(predecessorSource?[[predecessorSource,executionSource]]:[])]) {
      try { git(repository.directory,['merge-base','--is-ancestor',ancestor,descendant]); }
      catch { throw Object.assign(Error('Source integration changed'),{buildReason:'source-changed'}); }
    }
    if (git(repository.directory,['rev-parse',executionSource+'^{commit}']) !== executionSource || git(repository.directory,['rev-parse','--is-shallow-repository']) !== 'false') throw Error('Complete admitted source required');
    assertClaim();
    assertPreparedSource?.(repository.directory,executionSource);
    journal.selectSource(target.id,executionSource,request.requestId);
    for (const parent of [path.dirname(path.dirname(attempt.root)),path.dirname(attempt.root),attempt.root]) {
      if (!fs.existsSync(parent)) fs.mkdirSync(parent,{mode:0o700}); privateDirectory(parent);
    }
    const helper = path.resolve(__dirname,'../../../scripts/dev/create-task-worktree.py');
    const args = [helper,attempt.directory,'--repo',repository.directory,'--branch','codex/package-cd-'+target.id+'-'+request.requestId,'--base',executionSource];
    for (const include of includes(repository.directory,executionSource,target)) args.push('--include',include);
    await storage.run('/usr/bin/python3',args,{cwd:repository.directory,stdio:'ignore',shell:false},capacity,assertClaim);
    assertClaim();
    if (git(attempt.directory,['rev-parse','HEAD']) !== executionSource || digest(originalBytes(config,target)) !== digest(bytes) || retainedFiles(target) !== files || git(target.directory,['rev-parse','HEAD']) !== request.sourceCommit || readState().sha !== request.sourceCommit) throw Error('Original occurrence changed during source preparation');
    writeExclusive(attempt.stateFile,{});
    journal.finish(target.id,'active',undefined,request.requestId);
  } catch (error) {
    journal.finish(target.id,'blocked',error.nativeClosureUnconfirmed ? 'interrupted' : error.buildReason === 'source-changed' ? 'source-changed' : 'preparation-failed',request.requestId);
    if(error.nativeClosureUnconfirmed)throw error;
  }
}
/** A newer integrated source is a NEW occurrence, never Retry or settlement
 * of a closed failed stage. The main worker checks its fresh build gate/stopping state first. Its
 * bound dispatcher callback proves the held package lane and immediate closed
 * predecessor; source/state/configuration checks remain local to this journal. */
async function admitLatestSuccessor({config,target,journal,signature,recoveryJournal,packageSourceCommit,publish,assertClosedPredecessor}) {
  if (!supported(config,target) || !/^[a-f0-9]{40}$/.test(packageSourceCommit||'')) return false;
  const current=context(config,target,journal);
  if (current.record?.status!=='active' || !/^[a-f0-9]{40}$/.test(current.record.execution_source||'') || current.executionSource===packageSourceCommit) return false;
  const bytes=privateStateBytes(current.stateFile),state=JSON.parse(bytes);
  const failedStage=state.stage==='build'?0:target.stages.indexOf(state.stage);
  if (!['build-failed','attention'].includes(state.phase) || failedStage<0 || state.failureCommandClosed!==true || state.sha!==current.executionSource ||
      state.id!==target.id || state.package!==target.package || !Array.isArray(state.completedStages) ||
      JSON.stringify(state.completedStages)!==JSON.stringify(target.stages.slice(0,failedStage)) ||
      state.legacyPublicationSettlement!==undefined || state.legacyStageMigrationRequired===true || state.capacityBeforeFetch===true ||
      typeof state.startedAt!=='string' || typeof state.failedAt!=='string' ||
      !Number.isFinite(Date.parse(state.startedAt)) || !Number.isFinite(Date.parse(state.failedAt)) || Date.parse(state.startedAt)>Date.parse(state.failedAt)) return false;
  if (typeof assertClosedPredecessor!=='function' || typeof publish!=='function' || !recoveryJournal) throw Error('Bound successor admission required');
  if (recoveryJournal.unresolved(target.id) || recoveryJournal.deferred(target.id)) return false;
  assertActive(config,target,journal,signature);
  const buildScript=current.target.buildScript??'build',scope=current.target.rootScriptScope??'all';
  const expectedSignature=JSON.stringify([target.package,path.resolve(current.target.directory),config.branch,target.stages,target.inputs||[],...(buildScript==='build'?[]:[buildScript]),...(scope==='all'?[]:[{rootScriptScope:scope}])]);
  if (state.signature!==expectedSignature) throw Error('Failed build configuration changed');
  const operatorRequest=journal.operatorRequest(target.id);
  for (const name of ['targetId','sourceCommit','stage','failedAt']) if (operatorRequest[name]!==current.request[name]) throw Error('Original operator build grant changed');
  const original=originalBytes(config,target),originalState=JSON.parse(original),files=retainedFiles(target);
  if (originalState.sha!==operatorRequest.sourceCommit || originalState.stage!==operatorRequest.stage || originalState.failedAt!==operatorRequest.failedAt ||
      !['attention','build-failed'].includes(originalState.phase)) throw Error('Original retained failed occurrence changed');
  const observed=await observeMaster(config,target);
  if (!observed || observed.sourceCommit!==packageSourceCommit) return false;
  storage.assertCapacity(storage.configuration(target.directory,config.stateDirectory));
  const stateSha256=digest(bytes);
  const assertUnchanged=(inspectSource=true)=>{
    const prior=assertClosedPredecessor(current.executionSource);
    if (!prior || prior.owner!==path.posix.basename(target.package) || prior.status!=='closed' || prior.target_id!==target.id || (prior.target_source_commit??prior.source_commit)!==current.executionSource || prior.successor_source!==packageSourceCommit ||
        !Number.isFinite(Date.parse(prior.created_at)) || !Number.isFinite(Date.parse(prior.finished_at)) ||
        Date.parse(prior.created_at)>Date.parse(state.startedAt) || Date.parse(state.failedAt)>Date.parse(prior.finished_at)) throw Error('Exact failed build native closure required');
    if (digest(privateStateBytes(current.stateFile))!==stateSha256 || digest(originalBytes(config,target))!==current.record.original_digest ||
        retainedFiles(target)!==current.record.retained_files || recoveryJournal.unresolved(target.id) || recoveryJournal.deferred(target.id)) throw Error('Failed build changed before successor admission');
    // Git/native calls stay outside the short SQLite write transaction. The
    // held package lane, file digests and exact row CAS bind its final check.
    if (inspectSource && (git(target.directory,['rev-parse','HEAD'])!==operatorRequest.sourceCommit ||
        git(current.target.directory,['rev-parse','HEAD'])!==current.executionSource)) throw Error('Failed build source changed before successor admission');
    return prior;
  };
  const prior=assertUnchanged();
  const request=parsePackageCdBuildRequest(JSON.stringify({...operatorRequest,requestId:randomUUID(),buildSourceCommit:packageSourceCommit,requestedAt:new Date().toISOString()}));
  journal.successor(current.record,request,{operatorRequest,stateFile:current.stateFile,stateSha256,predecessorDispatch:prior},()=>assertUnchanged(false));
  await publish();
  await prepareClaimedBuild({config,target,request,journal,bytes:original,files,observed,sourceCommit:packageSourceCommit,
    readState:()=>JSON.parse(originalBytes(config,target)),predecessorSource:current.executionSource,assertAdmission:assertUnchanged});
  return true;
}
// This capability deliberately pins the reviewed code-only publisher. A new
// adapter/config shape needs its own review before it can replace a failed one.
const normalPublisherRevision='ee84ba6096369725a4c85020eb03e69b3c62208e';
const normalPublisherFiles=[
  ['packages/public-api/infra/scripts/deploy-hybrid.js','df690f4310b1a85b7b07eb8b06f827b71e2ca1adc8f59fa1186d07bd46bda5aa'],
  ['packages/public-api/infra/scripts/production-evidence.cjs','38c8413dd40e0dd6b1bb86bbe9e9e87dc917258a5d5ef55c23a926046f1f3e4a'],
  ['packages/public-api/infra/scripts/production-receipt.cjs','f4fb889eea2e8c382883e77dc50a845b177235eb2027f52082a72b847ee1aae6'],
  ['packages/public-api/infra/scripts/verify-production.cjs','6b9e99c36e056ac4b7b7e88bd169fd8b501615768c3618b3c544314e977e744e'],
  ['packages/public-api/infra/scripts/verify-remote-ui.cjs','a99f38fd8f904d378a3005e6bdc7f2af17f8ff86b3fc1b5d1564351d8705fded'],
  ['packages/public-api/wrangler.toml','14e7082b76810771706fa59ff929ea49138c01b52f174b0b55d9262dcd7144f7'],
  ['packages/public-api/wrangler-notification.toml','0a07153c7835f0b0d61b5d22ea4e40045d7ed16d342447298759cb15e24caf64'],
  ['packages/public-api/wrangler-subdomain-proxy.toml','c50ad0daa32681bce979d57e6bd303fb2ad0d599e18b99173a4966f701a7866a'],
  ['packages/public-api/wrangler-third-party-api.toml','5d6b0634416f20b68aa6a078fbaa69bb3e72af707d75b5ab224d7c6e1b9fb54d'],
  ['scripts/deploy/security-scan-web.js','7b58ad1b8fd173d7bd642da1764db757352cf8d85228a0548a236f5df73616d4'],
  ['scripts/deploy/native-package-manager.cjs','fef96749e6894da4b04d064f1b46e782dac917e3980f146efe3428c9fd199314'],
  ['scripts/deploy/cloudflare-deploy-auth.cjs','379103b7310bcf0dcbf591d98900c20ea11dde7259c13f76f1d060b679f2c4b4'],
  ['scripts/deploy/verify-public-api-release-source.cjs','0f55ef9d081f275ca3b95ddaf3813168013210fd51e805c50172e4227184a303'],
  ['scripts/deploy/package-receipt-files.cjs','9b6094eb795a8cf5a4d799f9808d1ec467e12680c81d37b4949a2c960bce5580'],
];
function assertNormalPublisher(directory,source){
  git(directory,['merge-base','--is-ancestor',normalPublisherRevision,source]);
  // Raw Git bytes, not UTF-8 reconstruction, bind every publisher/config input.
  for(const [relative,expected]of normalPublisherFiles){
    const bytes=execFileSync('git',['show',source+':'+relative],{cwd:directory,encoding:'buffer',timeout:10000,maxBuffer:4*1024*1024,stdio:['ignore','pipe','pipe'],env:{...process.env,GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0'}});
    if(digest(bytes)!==expected)throw Error('Reviewed code-only publication adapter changed');
  }
  const pkg=JSON.parse(git(directory,['show',source+':packages/public-api/package.json']));
  if(pkg.name!=='@aglit-ai/public-api'||pkg.scripts?.deploy!=='pnpm run security-scan && node infra/scripts/deploy-hybrid.js'||pkg.scripts?.['deploy:verify-production']!=='node infra/scripts/verify-production.cjs'||pkg.scripts.predeploy!==undefined||pkg.scripts.postdeploy!==undefined||pkg.scripts['security-scan']!=='node ../../scripts/deploy/security-scan-web.js --dirs dist/bundle/public-api,dist/bundle/subdomain,dist/bundle/third-party-api,dist/bundle/notification --skip-key-names'||pkg.scripts['presecurity-scan']!==undefined||pkg.scripts['postsecurity-scan']!==undefined||pkg.devDependencies?.wrangler!=='4.113.0')throw Error('Reviewed production command shape changed');
}
function noNormalPublicationStore(directory){
  const parent=path.join(directory,'.deploy-state');
  try{ownedRepository(parent);}catch(error){if(error.code!=='ENOENT')throw error;}
  try{fs.lstatSync(path.join(parent,'public-api-production'));return false;}catch(error){if(error.code==='ENOENT')return true;throw error;}
}
/** A completed fresh context can later have a distinct failed ordinary cycle.
 * A new desired CODE publication archives that outcome; it never retries,
 * settles or reports success for any earlier provider request. */
async function admitLatestPublicationSuccessor({config,target,journal,signature,recoveryJournal,packageSourceCommit,publish,assertOrdinaryClosedPredecessor,queuedRetry}){
  if(!supported(config,target)||target.id!=='public-api'||target.package!=='packages/public-api'||!/^([a-f0-9]{40})$/.test(packageSourceCommit||''))return false;
  const current=context(config,target,journal),record=current.record;
  if(record?.status!=='completed'||!/^([a-f0-9]{40})$/.test(record.execution_source||''))return false;
  const bytes=privateStateBytes(current.stateFile),state=JSON.parse(bytes);
  if(state.phase!=='attention'||state.stage!=='default'||state.failureCommandClosed!==true||state.id!==target.id||state.package!==target.package||
      !/^([a-f0-9]{40})$/.test(state.sha||'')||state.sha===packageSourceCommit||state.sha===current.executionSource||!Array.isArray(state.completedStages)||state.completedStages.length||
      !instant(state.startedAt)||!instant(state.failedAt)||Date.parse(state.startedAt)>Date.parse(state.failedAt)||!instant(state.completedAt)||Date.parse(state.completedAt)>Date.parse(state.startedAt)||
      state.legacyPublicationSettlement!==undefined||state.legacyStageMigrationRequired!==undefined||state.capacityBeforeFetch===true)return false;
  const recovery=state.recovery;
  if(recovery!==undefined&&!(recovery.status==='blocked'&&['publication-unconfirmed','retry-failed','stale-state','configuration-changed','source-changed'].includes(recovery.reason)&&instant(recovery.completedAt)&&Date.parse(recovery.completedAt)>=Date.parse(state.failedAt)))return false;
  if(typeof assertOrdinaryClosedPredecessor!=='function'||typeof publish!=='function'||!recoveryJournal)throw Error('Bound closed code-publication admission required');
  if(recoveryJournal.unresolved(target.id)||recoveryJournal.deferred(target.id)||!noNormalPublicationStore(current.target.directory))return false;
  let priorStages;
  try{priorStages=JSON.parse(record.signature)[3];}catch{throw Error('Original production plan signature unavailable');}
  if(!productionPlan(priorStages)||!productionPlan(target.stages)||priorStages.length>target.stages.length||record.signature!==planSignature(config,{...target,stages:priorStages})||
      signature!==planSignature(config,target)||state.signature!==planSignature(config,{...current.target,stages:priorStages}))throw Error('Only the fixed production verification plan may extend a failed code publication');
  assertActive(config,target,journal,record.signature);
  const operatorRequest=journal.operatorRequest(target.id),original=originalBytes(config,target),originalState=JSON.parse(original),files=retainedFiles(target);
  for(const name of ['targetId','sourceCommit','stage','failedAt'])if(operatorRequest[name]!==current.request[name])throw Error('Original operator build grant changed');
  if(originalState.sha!==operatorRequest.sourceCommit||originalState.stage!==operatorRequest.stage||originalState.failedAt!==operatorRequest.failedAt||!['attention','build-failed'].includes(originalState.phase))throw Error('Original retained failure changed');
  const observed=await observeMaster(config,target);if(!observed||observed.sourceCommit!==packageSourceCommit)return false;
  storage.assertCapacity(storage.configuration(target.directory,config.stateDirectory));
  const stateSha256=digest(bytes),stagePlan=journal.completedStagePlan(target.id);
  const assertUnchanged=(inspectSource=true)=>{
    const prior=assertOrdinaryClosedPredecessor(state.sha,target.id,state.failedAt);
    if(!closedCompletion(prior,target,state.sha,state.failedAt)||prior.successor_source!==packageSourceCommit)throw Error('Exact naturally closed failed target publication required');
    if(digest(privateStateBytes(current.stateFile))!==stateSha256||digest(originalBytes(config,target))!==record.original_digest||retainedFiles(target)!==record.retained_files||
        recoveryJournal.unresolved(target.id)||recoveryJournal.deferred(target.id)||!noNormalPublicationStore(current.target.directory))throw Error('Closed publication evidence changed before successor admission');
    if(inspectSource){
      ownedRepository(current.target.directory);
      if(git(target.directory,['rev-parse','HEAD'])!==operatorRequest.sourceCommit||git(current.target.directory,['rev-parse','HEAD'])!==state.sha||git(current.target.directory,['status','--porcelain','--untracked-files=normal']))throw Error('Failed publication source changed');
      git(current.target.directory,['merge-base','--is-ancestor',current.executionSource,state.sha]);
    }
    return prior;
  };
  const retryEvidence=queuedRetry===undefined?null:parsePackageCdRecoveryRequest(JSON.stringify(queuedRetry));
  if(retryEvidence&&retryEvidence.targetId!==target.id)throw Error('Original queued Retry scope changed');
  const prior=assertUnchanged(),archiveDirectory=path.join(paths(config,target,current.request).root,'closed-publications');
  privateDirectory(path.dirname(archiveDirectory));try{fs.mkdirSync(archiveDirectory,{mode:0o700});}catch(error){if(error.code!=='EEXIST')throw error;}privateDirectory(archiveDirectory);
  const archiveFile=path.join(archiveDirectory,stateSha256+'.json');
  try{const fd=fs.openSync(archiveFile,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|(fs.constants.O_NOFOLLOW||0),0o600);try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}catch(error){if(error.code!=='EEXIST')throw error;}
  for(const directory of [archiveDirectory,path.dirname(archiveDirectory)]){const fd=fs.openSync(directory,fs.constants.O_RDONLY);try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
  if(!privateStateBytes(archiveFile).equals(bytes))throw Error('Closed publication archive differs');
  const request=parsePackageCdBuildRequest(JSON.stringify({...operatorRequest,requestId:randomUUID(),buildSourceCommit:packageSourceCommit,requestedAt:new Date().toISOString()}));
  const admission=()=>{assertUnchanged();if(!privateStateBytes(archiveFile).equals(bytes))throw Error('Closed publication archive changed');};
  journal.publicationSuccessor(record,request,signature,{kind:'new-desired-code-publication-v1',operatorRequest,stateFile:current.stateFile,stateSha256,archiveFile,nativeClosure:prior,
    failedSource:state.sha,nextSource:packageSourceCommit,queuedRetry:retryEvidence,fromSignature:record.signature,toSignature:signature,completedStagePlan:stagePlan??null,adapterRevision:normalPublisherRevision},()=>{assertUnchanged(false);if(!privateStateBytes(archiveFile).equals(bytes))throw Error('Closed publication archive changed');});
  await publish();
  await prepareClaimedBuild({config,target,request,journal,bytes:original,files,observed,sourceCommit:packageSourceCommit,readState:()=>JSON.parse(originalBytes(config,target)),
    predecessorSource:state.sha,assertAdmission:admission,assertPreparedSource:assertNormalPublisher});
  return true;
}
/** A preparing outcome after process loss is never rerun or replaced. */
function reconcileBuild(config,target,journal,signature) {
  const current=context(config,target,journal);
  if (current.record?.status === 'preparing') journal.finish(target.id,'blocked','interrupted');
  else if(current.record?.status === 'active' && fs.existsSync(current.stateFile) && JSON.parse(privateStateBytes(current.stateFile)).supersededRelease !== undefined)
    supersedeBuild(config,target,journal,signature);
}
const completedPlanKeys=['version','targetId','requestId','recordSha256','requestSha256','fromSignature','toSignature','sourceCommit','completedAt','stateFile','archiveFile','stateSha256','nativeClosure'];
const instant=value=>typeof value==='string'&&Number.isFinite(Date.parse(value));
function planSignature(config,target) {
  const buildScript=target.buildScript??'build',scope=target.rootScriptScope??'all';
  return JSON.stringify([target.package,path.resolve(target.directory),config.branch,target.stages,target.inputs||[],...(buildScript==='build'?[]:[buildScript]),...(scope==='all'?[]:[{rootScriptScope:scope}])]);
}
function completedPlanTarget(config,target) {
  return supported(config,target) && ['packages/public-api','packages/web-app'].includes(target.package) && JSON.stringify(target.stages)===JSON.stringify(['default','verify-production']);
}
function closedCompletion(proof,target,source,completedAt) {
  return proof?.owner===path.posix.basename(target.package) && proof.target_id===target.id && proof.status==='closed' && proof.exit_signal===null &&
    (proof.target_source_commit??proof.source_commit)===source && instant(proof.created_at) && instant(proof.finished_at) &&
    Date.parse(proof.created_at)<=Date.parse(completedAt) && Date.parse(completedAt)<=Date.parse(proof.finished_at) &&
    Number.isSafeInteger(proof.worker_pid) && proof.worker_pid>1 && typeof proof.worker_birth==='string' && proof.worker_birth.length>0;
}
function completedPlanState(state,current,config,target) {
  return state && state.id===target.id && state.package===target.package && state.phase==='idle' && /^[a-f0-9]{40}$/.test(state.sha||'') && state.sha===state.deployedSha &&
    JSON.stringify(state.completedStages)===JSON.stringify(['default']) && state.signature===planSignature(config,{...current.target,stages:['default']}) &&
    instant(state.startedAt) && instant(state.completedAt) && Date.parse(state.startedAt)<=Date.parse(state.completedAt) &&
    state.legacyPublicationSettlement===undefined && state.legacyStageMigrationRequired===undefined && state.capacityBeforeFetch!==true &&
    (state.recovery===undefined || state.recovery?.status==='completed' && instant(state.recovery.completedAt) && Date.parse(state.recovery.completedAt)>=Date.parse(state.completedAt));
}
function validCompletedStagePlan(config,target,current,signature,event) {
  if(!event || !completedPlanTarget(config,target) || current.record?.status!=='completed')return false;
  if(!event || typeof event!=='object' || Array.isArray(event) || Object.keys(event).sort().join(',')!==[...completedPlanKeys].sort().join(','))throw Error('Closed completed-plan evidence required');
  const attempt=paths(config,target,current.request),archiveFile=path.join(attempt.root,'completed-stage-plans',event.stateSha256+'.json');
  if(event.version!==1 || event.targetId!==target.id || event.requestId!==current.request.requestId || event.recordSha256!==digest(Buffer.from(JSON.stringify(current.record))) ||
      event.requestSha256!==digest(Buffer.from(current.record.request_bytes)) || event.fromSignature!==current.record.signature || event.toSignature!==signature ||
      event.fromSignature!==planSignature(config,{...target,stages:['default']}) || event.toSignature!==planSignature(config,target) ||
      !/^[a-f0-9]{64}$/.test(event.stateSha256||'') || event.stateFile!==current.stateFile || event.archiveFile!==archiveFile ||
      !closedCompletion(event.nativeClosure,target,event.sourceCommit,event.completedAt))throw Error('Original completed-plan binding changed');
  privateDirectory(path.dirname(archiveFile));
  const bytes=privateStateBytes(archiveFile),state=JSON.parse(bytes);
  if(digest(bytes)!==event.stateSha256 || !completedPlanState(state,current,config,target) || state.sha!==event.sourceCommit || state.completedAt!==event.completedAt)throw Error('Archived completed-plan state changed');
  return true;
}
/** An append-only authorization for one known plan extension. The original
 * intent, retained failure, completed state and journal row are never rewritten;
 * normal release admission must still build the newest source under the new plan. */
async function adoptCompletedStagePlan({config,target,journal,signatureFor,recoveryJournal,assertClosedTargetSource}) {
  if(!completedPlanTarget(config,target))return false;
  const current=context(config,target,journal),record=current.record;
  if(!record)return false;
  if(typeof signatureFor!=='function')throw Error('Canonical completed-plan signature required');
  const signature=signatureFor(target);
  if(signature!==planSignature(config,target))throw Error('Completed-plan signature definition changed');
  if(record.signature===signature)return false;
  if(validCompletedStagePlan(config,target,current,signature,journal.completedStagePlan(target.id)))return false;
  if(record.status!=='completed' || record.signature!==signatureFor({...target,stages:['default']}) || !recoveryJournal || typeof assertClosedTargetSource!=='function')throw Error('Only a naturally completed original production plan may be extended');
  assertActive(config,target,journal,record.signature);
  const bytes=privateStateBytes(current.stateFile),state=JSON.parse(bytes),stateSha256=digest(bytes);
  if(!completedPlanState(state,current,config,target))throw Error('Original idle default-stage completion required; preserve pending work');
  const localGit=args=>execFileSync('git',['--no-optional-locks','-c','core.fsmonitor=false','-c','core.commitGraph=false',...args],{cwd:current.target.directory,encoding:'utf8',timeout:5000,maxBuffer:2*1024*1024,stdio:['ignore','pipe','pipe'],env:{...process.env,GIT_OPTIONAL_LOCKS:'0',GIT_NO_LAZY_FETCH:'1',GIT_NO_REPLACE_OBJECTS:'1',GIT_TERMINAL_PROMPT:'0'}}).trim();
  const source=()=>{
    ownedRepository(current.target.directory);
    if(localGit(['rev-parse','--show-toplevel'])!==current.target.directory || localGit(['rev-parse','HEAD'])!==state.sha || localGit(['status','--porcelain','--untracked-files=normal']))throw Error('Completed production source changed');
    if(!/^[a-f0-9]{40}$/.test(current.executionSource||''))throw Error('Original completed build execution source required');
    localGit(['merge-base','--is-ancestor',current.executionSource,state.sha]);
  };
  const assertFiles=()=>{
    if(digest(privateStateBytes(current.stateFile))!==stateSha256 || digest(originalBytes(config,target))!==record.original_digest || retainedFiles(target)!==record.retained_files ||
        recoveryJournal.unresolved(target.id) || recoveryJournal.deferred(target.id))throw Error('Completed production occurrence or recovery changed');
  };
  const nativeProof=async()=>{
    const proof=await assertClosedTargetSource(state.sha,target.id,state.completedAt);
    if(!closedCompletion(proof,target,state.sha,state.completedAt))throw Error('Exact naturally closed production target/source/completion required');
    return proof;
  };
  source();assertFiles();const proof=await nativeProof();
  storage.assertCapacity(storage.configuration(target.directory,config.stateDirectory));
  const archiveDirectory=path.join(paths(config,target,current.request).root,'completed-stage-plans');
  privateDirectory(path.dirname(archiveDirectory));
  try{fs.mkdirSync(archiveDirectory,{mode:0o700});}catch(error){if(error.code!=='EEXIST')throw error;}privateDirectory(archiveDirectory);
  const archiveFile=path.join(archiveDirectory,stateSha256+'.json');
  try{
    const fd=fs.openSync(archiveFile,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|(fs.constants.O_NOFOLLOW||0),0o600);
    try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  }catch(error){if(error.code!=='EEXIST')throw error;}
  for(const directory of [archiveDirectory,path.dirname(archiveDirectory)]){const fd=fs.openSync(directory,fs.constants.O_RDONLY);try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
  if(!privateStateBytes(archiveFile).equals(bytes))throw Error('Original completed-plan archive differs');
  source();assertFiles();if(JSON.stringify(await nativeProof())!==JSON.stringify(proof))throw Error('Completed-plan native closure changed');
  const event={version:1,targetId:target.id,requestId:current.request.requestId,recordSha256:digest(Buffer.from(JSON.stringify(record))),requestSha256:digest(Buffer.from(record.request_bytes)),
    fromSignature:record.signature,toSignature:signature,sourceCommit:state.sha,completedAt:state.completedAt,stateFile:current.stateFile,archiveFile,stateSha256,nativeClosure:proof};
  journal.adoptStagePlan(record,event,()=>{assertFiles();if(!privateStateBytes(archiveFile).equals(bytes))throw Error('Completed-plan archive changed');});
  if(!validCompletedStagePlan(config,target,context(config,target,journal),signature,journal.completedStagePlan(target.id)))throw Error('Completed-plan admission readback changed');
  return true;
}
function assertActive(config,target,journal,signature) {
  const current = context(config,target,journal), record=current.record;
  if (!continuesQueue(record)) return current;
  ownedRepository(target.directory);
  if (record.retained_files !== retainedFiles(target) || record.signature !== signature && !validCompletedStagePlan(config,target,current,signature,journal.completedStagePlan(target.id)) || digest(originalBytes(config,target)) !== record.original_digest) throw Error('Retained occurrence or build configuration changed');
  if (git(target.directory,['rev-parse','HEAD']) !== current.request.sourceCommit) throw Error('Retained source checkout changed');
  if (record.status === 'active' && git(current.target.directory,['rev-parse','HEAD']) !== current.executionSource) throw Error('Admitted build source changed');
  if(record.status === 'superseded') {
    const state=JSON.parse(privateStateBytes(current.stateFile));
    if(state.sha === current.executionSource && (state.phase !== 'idle' || typeof state.supersededRelease !== 'string'))throw Error('Closed superseded build state unavailable');
  }
  return current;
}
function supersedeBuild(config,target,journal,signature) {
  const current=assertActive(config,target,journal,signature);
  if(current.record?.status !== 'active')return;
  const state=JSON.parse(privateStateBytes(current.stateFile)), archiveName=state.supersededRelease;
  if(typeof archiveName !== 'string' || !new RegExp('^'+target.id+'-'+current.executionSource+'-[a-f0-9-]{36}\\.json$').test(archiveName))throw Error('Closed fresh-build supersession unavailable');
  const archive=JSON.parse(privateStateBytes(path.join(config.stateDirectory,'superseded',archiveName)));
  if(archive.sha !== current.executionSource || archive.phase !== 'superseded' || archive.commandClosed !== true ||
    !/^[a-f0-9]{40}$/.test(archive.supersededBy || '') || archive.supersededBy === archive.sha || !target.stages.includes(archive.pendingStage))throw Error('Original fresh-build supersession differs');
  const expected={...archive,phase:'idle',checkedAt:archive.supersededAt,supersededRelease:archiveName};
  for(const key of ['pendingStage','supersededBy','supersededAt','commandClosed','observedSha','stage','error'])delete expected[key];
  // Recovery reporting may settle independently after a journal interruption;
  // it does not alter the closed release or grant another command admission.
  const actual={...state};delete actual.recovery;delete expected.recovery;
  if(JSON.stringify(actual) !== JSON.stringify(expected))throw Error('Closed fresh-build state changed before supersession');
  // The matching private archive proves this exact occurrence's child closed.
  // A crash before this transaction is reconciled from those same fixed bytes.
  journal.supersede(target.id,current.request.requestId);
}
module.exports={supported,observeMaster,createBuildJournal,context,admitBuild,admitLatestSuccessor,reconcileBuild,assertActive,continuesQueue,supersedeBuild,admitLatestPublicationSuccessor,adoptCompletedStagePlan};
