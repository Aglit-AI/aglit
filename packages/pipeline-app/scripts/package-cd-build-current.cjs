'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const { parsePackageCdBuildRequest, parsePackageCdBuildStatus, parseRetainedFailure } = require('../src/package-cd-report.cjs');
const { nativeActivityObservation } = require('./package-cd-retry-admission.cjs');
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
function observeMaster(config, target) {
  if (!supported(config, target)) return undefined;
  try {
    const {directory} = durableRepository(target);
    const output = git(directory, ['ls-remote','--exit-code','origin','refs/heads/master']);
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
const originalBytes = (config,target) => privateStateBytes(originalFile(config,target));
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
 * replaced. The original queue lock is held for every journal access. */
function createBuildJournal(stateDirectory, readOnly = false) {
  if (readOnly && !fs.existsSync(stateDirectory)) return undefined;
  privateDirectory(stateDirectory);
  const file = path.join(stateDirectory,'build-current.sqlite');
  if (readOnly) { try { fs.lstatSync(file); } catch (error) { if (error.code === 'ENOENT') return undefined; throw error; } }
  else { try { fs.closeSync(fs.openSync(file,'wx',0o600)); } catch (error) { if (error.code !== 'EEXIST') throw error; } }
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.uid !== process.getuid() || stat.mode & 0o077 || fs.realpathSync(file) !== file) throw Error('Private build intent journal required');
  const database = new DatabaseSync(file,{readOnly});
  if (!readOnly) database.exec('PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS attempts (target_id TEXT PRIMARY KEY, request_id TEXT NOT NULL UNIQUE, request_bytes TEXT NOT NULL, signature TEXT NOT NULL, original_digest TEXT NOT NULL, retained_files TEXT NOT NULL, retained_failure TEXT NOT NULL, status TEXT NOT NULL, reason TEXT)');
  const get = database.prepare('SELECT * FROM attempts WHERE target_id = ?');
  return {
    get: id => get.get(id),
    claim(request, signature, bytes, files, failure) {
      database.prepare('INSERT INTO attempts VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)').run(request.targetId,request.requestId,JSON.stringify(request),signature,digest(bytes),files,JSON.stringify(failure),'preparing');
      return get.get(request.targetId);
    },
    finish(targetId, phase, reason) { database.prepare('UPDATE attempts SET status = ?, reason = ? WHERE target_id = ?').run(phase,reason ?? null,targetId); },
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
    buildCurrent:status(record), retainedFailure:parseRetainedFailure(JSON.parse(record.retained_failure))};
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
async function admitBuild({config,target,request,journal,signature,recoveryJournal,readState,publish}) {
  request = parsePackageCdBuildRequest(JSON.stringify(request));
  if (!request || journal.get(target.id)) return;
  const bytes = originalBytes(config,target), state = JSON.parse(bytes);
  let reason;
  if (!supported(config,target) || request.targetId !== target.id || !['attention','build-failed'].includes(state.phase) || state.sha !== request.sourceCommit || state.stage !== request.stage || state.failedAt !== request.failedAt) reason='stale-state';
  else if (recoveryJournal.unresolved(target.id) || recoveryJournal.deferred(target.id)) reason='native-work-active';
  else reason = nativeActivityObservation(target.directory);
  const observed = !reason && observeMaster(config,target);
  if (!reason && !observed) return;
  if (!reason && git(target.directory,['rev-parse','HEAD']) !== request.sourceCommit) reason='source-changed';
  const retained = parseRetainedFailure({sourceCommit:request.sourceCommit,stage:request.stage,failedAt:request.failedAt,phase:state.phase,completedStages:state.completedStages || []});
  const files=retainedFiles(target);
  journal.claim(request,signature,bytes,files,retained);
  await publish();
  if (reason) { journal.finish(target.id,'blocked',reason); return; }
  try {
    const repository = durableRepository(target), attempt = paths(config,target,request);
    // Fetch only objects; no original refs, FETCH_HEAD, index, HEAD or files move.
    const capacity=storage.configuration(target.directory,config.stateDirectory);
    await storage.run('git',['fetch','--no-tags','--no-auto-maintenance','--no-recurse-submodules','--no-write-fetch-head','origin',request.buildSourceCommit,observed.sourceCommit],{cwd:repository.directory,stdio:'ignore',shell:false,env:{...process.env,GIT_TERMINAL_PROMPT:'0'}},capacity);
    for (const [ancestor,descendant] of [[request.sourceCommit,request.buildSourceCommit],[request.buildSourceCommit,observed.sourceCommit]]) {
      try { git(repository.directory,['merge-base','--is-ancestor',ancestor,descendant]); }
      catch { throw Object.assign(Error('Source integration changed'),{buildReason:'source-changed'}); }
    }
    if (git(repository.directory,['rev-parse',request.buildSourceCommit+'^{commit}']) !== request.buildSourceCommit || git(repository.directory,['rev-parse','--is-shallow-repository']) !== 'false') throw Error('Complete admitted source required');
    for (const parent of [path.dirname(path.dirname(attempt.root)),path.dirname(attempt.root),attempt.root]) {
      if (!fs.existsSync(parent)) fs.mkdirSync(parent,{mode:0o700}); privateDirectory(parent);
    }
    const helper = path.resolve(__dirname,'../../../scripts/dev/create-task-worktree.py');
    const args = [helper,attempt.directory,'--repo',repository.directory,'--branch','codex/package-cd-'+target.id+'-'+request.requestId,'--base',request.buildSourceCommit];
    for (const include of includes(repository.directory,request.buildSourceCommit,target)) args.push('--include',include);
    await storage.run('/usr/bin/python3',args,{cwd:repository.directory,stdio:'ignore',shell:false},capacity);
    if (git(attempt.directory,['rev-parse','HEAD']) !== request.buildSourceCommit || digest(originalBytes(config,target)) !== digest(bytes) || retainedFiles(target) !== files || git(target.directory,['rev-parse','HEAD']) !== request.sourceCommit || readState().sha !== request.sourceCommit || nativeActivityObservation(target.directory)) throw Error('Original occurrence changed during source preparation');
    writeExclusive(attempt.stateFile,{});
    journal.finish(target.id,'active');
  } catch (error) { journal.finish(target.id,'blocked',error.nativeClosureUnconfirmed ? 'interrupted' : error.buildReason === 'source-changed' ? 'source-changed' : 'preparation-failed'); }
}
/** A preparing outcome after process loss is never rerun or replaced. */
function reconcileBuild(config,target,journal,signature) {
  const current=context(config,target,journal);
  if (current.record?.status === 'preparing') journal.finish(target.id,'blocked','interrupted');
  else if(current.record?.status === 'active' && fs.existsSync(current.stateFile) && JSON.parse(privateStateBytes(current.stateFile)).supersededRelease !== undefined)
    supersedeBuild(config,target,journal,signature);
}
function assertActive(config,target,journal,signature) {
  const current = context(config,target,journal), record=current.record;
  if (!continuesQueue(record)) return current;
  ownedRepository(target.directory);
  if (record.retained_files !== retainedFiles(target) || record.signature !== signature || digest(originalBytes(config,target)) !== record.original_digest) throw Error('Retained occurrence or build configuration changed');
  if (git(target.directory,['rev-parse','HEAD']) !== current.request.sourceCommit) throw Error('Retained source checkout changed');
  if (record.status === 'active' && git(current.target.directory,['rev-parse','HEAD']) !== current.request.buildSourceCommit) throw Error('Admitted build source changed');
  if(record.status === 'superseded') {
    const state=JSON.parse(privateStateBytes(current.stateFile));
    if(state.sha === current.request.buildSourceCommit && (state.phase !== 'idle' || typeof state.supersededRelease !== 'string'))throw Error('Closed superseded build state unavailable');
  }
  const reason=nativeActivityObservation(target.directory);
  if (reason) throw Error('Retained occurrence native activity is not confirmed quiescent');
  return current;
}
function supersedeBuild(config,target,journal,signature) {
  const current=assertActive(config,target,journal,signature);
  if(current.record?.status !== 'active')return;
  const state=JSON.parse(privateStateBytes(current.stateFile)), archiveName=state.supersededRelease;
  if(typeof archiveName !== 'string' || !new RegExp('^'+target.id+'-'+current.request.buildSourceCommit+'-[a-f0-9-]{36}\\.json$').test(archiveName))throw Error('Closed fresh-build supersession unavailable');
  const archive=JSON.parse(privateStateBytes(path.join(config.stateDirectory,'superseded',archiveName)));
  if(archive.sha !== current.request.buildSourceCommit || archive.phase !== 'superseded' || archive.commandClosed !== true ||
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
module.exports={supported,observeMaster,createBuildJournal,context,admitBuild,reconcileBuild,assertActive,continuesQueue,supersedeBuild};
