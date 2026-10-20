'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const exec = promisify(execFile);
const { DatabaseSync } = require('node:sqlite');
const { parsePackageCdBuildRequest, parsePackageCdBuildStatus, parseRetainedFailure } = require('../src/package-cd-report.cjs');
const storage = require('./package-cd-storage.cjs');
const git = (directory, args) => execFileSync('git', args, {cwd:directory,encoding:'utf8',timeout:60000,maxBuffer:8*1024*1024,stdio:['ignore','pipe','pipe'],env:{...process.env,GIT_TERMINAL_PROMPT:'0'}}).trim();
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const originalFile = (config, target) => path.join(config.stateDirectory, target.id + '.json');
function supported(config, target) {
  return process.platform === 'darwin' && config.branch === 'master' && config.report?.key === 'package-cd:agle' &&
    (!target.platform || target.platform === 'darwin') &&
    (target.package === 'packages/desktop-app' && (target.buildScript ?? 'build') === 'build' && JSON.stringify(target.stages) === JSON.stringify(['canary','verify-canary','default','verify-production']) ||
      target.package === 'packages/public-api' && ['build','build:raw'].includes(target.buildScript ?? 'build') && JSON.stringify(target.stages) === JSON.stringify(['default']));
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
function status(record) {
  const request = parsePackageCdBuildRequest(record.request_bytes);
  return parsePackageCdBuildStatus({requestId:request.requestId,status:record.status,sourceCommit:request.buildSourceCommit,requestedAt:request.requestedAt,...(record.reason ? {reason:record.reason} : {})});
}
function originalBytes(config,target) {
  const file=originalFile(config,target), before=fs.lstatSync(file);
  if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.uid!==process.getuid()||before.mode&0o077||before.size>1048576||fs.realpathSync(file)!==file)throw Error('Retained state custody unavailable');
  const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
  try {
    const held=fs.fstatSync(fd),bytes=Buffer.alloc(before.size+1),length=fs.readSync(fd,bytes,0,bytes.length,0),after=fs.lstatSync(file),last=fs.fstatSync(fd);
    if(['dev','ino','size','mode','uid','nlink','mtimeMs','ctimeMs'].some(key=>before[key]!==held[key]||held[key]!==after[key]||held[key]!==last[key])||length!==before.size)throw Error('Retained state changed');
    return bytes.subarray(0,length);
  } finally {fs.closeSync(fd);}
}
function retainedFiles(target) {
  const names=[target.package+'/package.json',...(target.package === 'packages/desktop-app' ? ['.deploy-state/desktop-app-package.json'] : [])];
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
  database.exec('PRAGMA busy_timeout=5000');
  if (!readOnly) database.exec('PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS attempts (target_id TEXT PRIMARY KEY, request_id TEXT NOT NULL UNIQUE, request_bytes TEXT NOT NULL, signature TEXT NOT NULL, original_digest TEXT NOT NULL, retained_files TEXT NOT NULL, retained_failure TEXT NOT NULL, status TEXT NOT NULL, reason TEXT); CREATE TABLE IF NOT EXISTS attempt_events (sequence INTEGER PRIMARY KEY, target_id TEXT NOT NULL, occurred_at TEXT NOT NULL, kind TEXT NOT NULL, record_bytes TEXT NOT NULL); CREATE TABLE IF NOT EXISTS execution_sources (target_id TEXT PRIMARY KEY, source_commit TEXT NOT NULL)');
  const get = database.prepare('SELECT * FROM attempts WHERE target_id = ?');
  const executionSource = readOnly && !database.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='execution_sources'").get() ? undefined : database.prepare('SELECT source_commit FROM execution_sources WHERE target_id = ?');
  const record = id => { const value = get.get(id); return value && {...value, execution_source:executionSource?.get(id)?.source_commit}; };
  return {
    get: record,
    claim(request, signature, bytes, files, failure) {
      database.prepare('INSERT INTO attempts VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)').run(request.targetId,request.requestId,JSON.stringify(request),signature,digest(bytes),files,JSON.stringify(failure),'preparing');
      return record(request.targetId);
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
    selectSource(targetId, sourceCommit) {
      if (!/^[a-f0-9]{40}$/.test(sourceCommit)) throw Error('Integrated execution source required');
      database.prepare('INSERT INTO execution_sources VALUES (?,?) ON CONFLICT(target_id) DO UPDATE SET source_commit=excluded.source_commit').run(targetId,sourceCommit);
    },
    finish(targetId, phase, reason) { database.prepare('UPDATE attempts SET status = ?, reason = ? WHERE target_id = ?').run(phase,reason ?? null,targetId); },
    close() { database.close(); },
  };
}
function context(config, target, journal) {
  const record = journal?.get(target.id);
  if (!record) return {target, stateFile:originalFile(config,target)};
  const request = parsePackageCdBuildRequest(record.request_bytes);
  if (!request || request.targetId !== target.id) throw Error('Original new-build binding unavailable');
  const attempt = paths(config,target,request);
  return {target:['active','completed'].includes(record.status) ? {...target,directory:attempt.directory,...(target.package === 'packages/public-api' ? {buildScript:'build'} : {})} : target,
    stateFile:['active','completed'].includes(record.status) ? attempt.stateFile : originalFile(config,target), record, request,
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
  const fixed = ['scripts','patches','assets/icons','skills/aglit-product-architecture','packages/pipeline-app','packages/chrome-extension','packages/desktop-app','packages/host-setup-shared','packages/web-app/public'];
  for (const name of fixed) visit([...packages.values()].find(entry=>entry.directory===name));
  // All workspace manifests keep filtered frozen-lockfile resolution complete;
  // their unselected executable sources/dependencies are not materialized.
  return [...new Set([...selected,...files,...fixed,...(target.inputs || [])])].filter(name => git(directory,['ls-tree',source,'--',name]));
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
  try {
    const repository = durableRepository(target);
    // Fetch only objects; no original refs, FETCH_HEAD, index, HEAD or files move.
    const capacity=storage.configuration(target.directory,config.stateDirectory);
    const executionSource=sourceCommit||observed.sourceCommit;
    if(!/^[a-f0-9]{40}$/.test(executionSource))throw Error('Complete integrated package source required');
    await storage.run('git',['fetch','--no-tags','--no-auto-maintenance','--no-recurse-submodules','--no-write-fetch-head','origin',request.buildSourceCommit,observed.sourceCommit,executionSource],{cwd:repository.directory,stdio:'ignore',shell:false,env:{...process.env,GIT_TERMINAL_PROMPT:'0'}},capacity);
    for (const [ancestor,descendant] of [[request.sourceCommit,request.buildSourceCommit],[request.buildSourceCommit,executionSource],[executionSource,observed.sourceCommit]]) {
      try { git(repository.directory,['merge-base','--is-ancestor',ancestor,descendant]); }
      catch { throw Object.assign(Error('Source integration changed'),{buildReason:'source-changed'}); }
    }
    if (git(repository.directory,['rev-parse',executionSource+'^{commit}']) !== executionSource || git(repository.directory,['rev-parse','--is-shallow-repository']) !== 'false') throw Error('Complete admitted source required');
    journal.selectSource(target.id,executionSource);
    for (const parent of [path.dirname(path.dirname(attempt.root)),path.dirname(attempt.root),attempt.root]) {
      if (!fs.existsSync(parent)) fs.mkdirSync(parent,{mode:0o700}); privateDirectory(parent);
    }
    const helper = path.resolve(__dirname,'../../../scripts/dev/create-task-worktree.py');
    const args = [helper,attempt.directory,'--repo',repository.directory,'--branch','codex/package-cd-'+target.id+'-'+request.requestId,'--base',executionSource];
    for (const include of includes(repository.directory,executionSource,target)) args.push('--include',include);
    await storage.run('/usr/bin/python3',args,{cwd:repository.directory,stdio:'ignore',shell:false},capacity);
    if (git(attempt.directory,['rev-parse','HEAD']) !== executionSource || digest(originalBytes(config,target)) !== digest(bytes) || retainedFiles(target) !== files || git(target.directory,['rev-parse','HEAD']) !== request.sourceCommit || readState().sha !== request.sourceCommit) throw Error('Original occurrence changed during source preparation');
    writeExclusive(attempt.stateFile,{});
    journal.finish(target.id,'active');
  } catch (error) {
    journal.finish(target.id,'blocked',error.nativeClosureUnconfirmed ? 'interrupted' : error.buildReason === 'source-changed' ? 'source-changed' : 'preparation-failed');
    if(error.nativeClosureUnconfirmed)throw error;
  }
}
/** A preparing outcome after process loss is never rerun or replaced. */
function reconcileBuild(target,journal) {
  if (journal.get(target.id)?.status === 'preparing') journal.finish(target.id,'blocked','interrupted');
}
function assertActive(config,target,journal,signature) {
  const current = context(config,target,journal), record=current.record;
  if (!record || !['active','completed'].includes(record.status)) return current;
  ownedRepository(target.directory);
  if (record.retained_files !== retainedFiles(target) || record.signature !== signature || digest(originalBytes(config,target)) !== record.original_digest) throw Error('Retained occurrence or build configuration changed');
  if (git(target.directory,['rev-parse','HEAD']) !== current.request.sourceCommit) throw Error('Retained source checkout changed');
  if (record.status === 'active' && git(current.target.directory,['rev-parse','HEAD']) !== current.executionSource) throw Error('Admitted build source changed');
  return current;
}
module.exports={supported,observeMaster,createBuildJournal,context,admitBuild,reconcileBuild,assertActive};
