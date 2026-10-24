'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash, randomUUID, randomBytes, timingSafeEqual } = require('node:crypto');
const { execFile, execFileSync, spawn } = require('node:child_process');
const { promisify } = require('node:util');
const { DatabaseSync } = require('node:sqlite');
const storage = require('./package-cd-storage.cjs');
const { readCapacityOwnership } = require('./package-cd-capacity-status.cjs');
const { canonicalPackageOwner } = require('./package-cd-dispatcher.cjs');
const exec = promisify(execFile);
const root = path.resolve(__dirname, '../../..');
const script = path.join(__dirname, 'package-cd.cjs');
const heavy = path.join(root, 'scripts/deploy/with-heavy-deploy-lease.js');
const globalRoot = path.join(os.homedir(), '.aglit-ai/deploy/aglit-ai/.deploy-locks');
const invocationEnv = 'AGLIT_PACKAGE_CD_CONTROLLER_INVOCATION';
const sha = /^[a-f0-9]{40}$/, uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const manifests = ['public-api', 'web-app', 'model-proxy-service', 'mobile-app', 'desktop-app', 'host-app'].map(name => 'packages/' + name + '/package.json');
// Host preflight admits the sealed vendor helper against these exact authored
// bytes before fetching target source or installing any build dependencies.
const vendorBootstrapSources = ['scripts/vm/mac/customer-vendor-bootstrap-native.swift',
  'scripts/vm/mac/customer-vendor-bootstrap.swift', 'scripts/vm/mac/customer-vendor-bootstrap.schema.json'];
// UI/browser changes do not restart a controller. Its executable source,
// parser, manifests and native/source-preparation policy do.
const closure = ['packages/pipeline-app/scripts', 'packages/pipeline-app/src/package-cd-report.cjs', 'packages/pipeline-app/src/package-cd-report.d.cts',
  'packages/pipeline-app/package.json', 'scripts/deploy', 'scripts/dev', 'scripts/install', 'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', '.npmrc', '.nvmrc', ...manifests, ...vendorBootstrapSources];
const materialize = ['packages/pipeline-app/scripts', 'packages/pipeline-app/src/package-cd-report.cjs', 'packages/pipeline-app/src/package-cd-report.d.cts',
  'packages/pipeline-app/package.json', 'scripts/deploy', 'scripts/dev', 'scripts/install', ...manifests, ...vendorBootstrapSources];
const preparationSteps = new Set(['request-binding','native-lease','git-fetch','integrated-source','source-worktree','source-lock','source-readback']);
const capacityReasons = new Set(['low-space','guest-reserve','inventory','configuration','stale-frame','future-frame','malformed-frame','disk-identity','trust-pin','ssh-error','ssh-exit','ssh-stderr','route-unavailable']);
const diagnosticOperations = new Set(['revision','source-paths','source-kind','branch-name','configuration','source-materialize','worktree-create','sparse-init','sparse-patterns','other','preflight']);
function taskDiagnostic(file) {
  const value=JSON.parse(bytes(file,4096));
  if(!value||Object.keys(value).sort().join(',')!=='cause,detail,elapsedMs,kind,operation,status,timeoutMs'||value.kind!=='aglit-task-worktree-failure-v1'||
    !diagnosticOperations.has(value.operation)||!['timeout','spawn','exit','validation'].includes(value.cause)||!['unclassified','missing-object','git-lock','access','transport'].includes(value.detail)||
    !Number.isSafeInteger(value.elapsedMs)||value.elapsedMs<0||value.elapsedMs>3600000||![null,60000].includes(value.timeoutMs)||
    value.status!==null&&(!Number.isSafeInteger(value.status)||value.status< -128||value.status>255))throw Error('Invalid private source diagnostic');
  return value;
}
function preparationFailure(file,record) {
  const value=read(file),keys=['kind','id','sourceCommit','step','elapsedMs','helper','capacityReason','code','packageCommandStarted','packageCommandClosed','nativeClosureUnconfirmed'];
  if(!value||Object.keys(value).sort().join(',')!==keys.sort().join(',')||value.kind!=='aglit-package-cd-source-failure-v1'||value.id!==record.id||value.sourceCommit!==record.sourceCommit||
    !preparationSteps.has(value.step)||!Number.isSafeInteger(value.elapsedMs)||value.elapsedMs<0||value.elapsedMs>3600000||
    value.capacityReason!==null&&!capacityReasons.has(value.capacityReason)||value.code!==null&&!/^[A-Z][A-Z0-9_]{0,63}$/.test(value.code)||
    ['packageCommandStarted','packageCommandClosed','nativeClosureUnconfirmed'].some(key=>![null,true,false].includes(value[key])))throw Error('Invalid private preparation failure');
  if(value.helper!==null&&!sameTaskDiagnostic(value.helper,taskDiagnostic(path.join(path.dirname(file),'source-helper-failure.json'))))throw Error('Source diagnostic changed');
  return value;
}
function sameTaskDiagnostic(a,b){return JSON.stringify(a)===JSON.stringify(b);}
const gitEnv = () => ({ ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1', GIT_OPTIONAL_LOCKS: '0' });
function git(directory, args) {
  return execFileSync('git', ['--no-optional-locks', '-c', 'core.commitGraph=false', '-c', 'core.fsmonitor=false', ...args],
    { cwd: directory, encoding: 'utf8', timeout: 60000, maxBuffer: 8 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'], env: gitEnv() }).trim();
}
function directory(file, privateMode = true) {
  const stat = fs.lstatSync(file);
  if (!stat.isDirectory() || stat.isSymbolicLink() || fs.realpathSync(file) !== file || stat.uid !== process.getuid() || stat.mode & (privateMode ? 0o077 : 0o022)) throw Error('Original controller directory custody required');
}
function bytes(file, maximum = 1024 * 1024, privateMode = true) {
  const before = fs.lstatSync(file);
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.uid !== process.getuid() || before.mode & (privateMode ? 0o077 : 0o022) || before.size < 1 || before.size > maximum || fs.realpathSync(file) !== file) throw Error('Original controller file custody required');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const held = fs.fstatSync(fd), value = fs.readFileSync(fd), after = fs.lstatSync(file), last = fs.fstatSync(fd);
    if (value.length !== before.size || ['dev', 'ino', 'size', 'uid', 'mode', 'nlink', 'mtimeMs', 'ctimeMs'].some(key => before[key] !== held[key] || held[key] !== after[key] || held[key] !== last[key])) throw Error('Controller file changed');
    return value;
  } finally { fs.closeSync(fd); }
}
function read(file) { return JSON.parse(bytes(file)); }
function exclusive(file, value) {
  const fd = fs.openSync(file, 'wx', 0o600);
  try { fs.writeFileSync(fd, JSON.stringify(value) + '\n'); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  const parent = fs.openSync(path.dirname(file), fs.constants.O_RDONLY);
  try { fs.fsyncSync(parent); } finally { fs.closeSync(parent); }
}
function replace(file, value) {
  const temporary = file + '.' + randomUUID() + '.tmp';
  exclusive(temporary, value); fs.renameSync(temporary, file);
  const fd = fs.openSync(path.dirname(file), fs.constants.O_RDONLY);
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
function absent(file) { try { fs.lstatSync(file); return false; } catch (error) { if (error.code === 'ENOENT') return true; throw error; } }
function birth(pid) {
  if (!Number.isSafeInteger(pid) || pid < 2) throw Error('Actual controller process required');
  return execFileSync('/bin/ps', ['-p', String(pid), '-o', 'lstart='], { encoding: 'utf8', timeout: 5000, maxBuffer: 1024, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}
function lock(file, existing = false) {
  if (absent(file)) {
    if (existing) throw Error('Original controller lease unavailable');
    fs.closeSync(fs.openSync(file, 'wx', 0o600));
  }
  const before = fs.lstatSync(file);
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.uid !== process.getuid() || before.mode & 0o022 || fs.realpathSync(file) !== file) throw Error('Original controller lock custody required');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const held = fs.fstatSync(fd);
    if (held.ino !== before.ino || held.dev !== before.dev || held.uid !== before.uid || held.mode !== before.mode || held.nlink !== 1) throw Error('Controller lock changed');
  } finally { fs.closeSync(fd); }
  const db = new DatabaseSync(file);
  try {
    const after = fs.lstatSync(file);
    if (after.ino !== before.ino || after.dev !== before.dev) throw Error('Controller lock changed');
    db.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE'); return db;
  }
  catch (error) {
    db.close();
    if (Number.isInteger(error.errcode) && [5, 6].includes(error.errcode & 255) || /^(?:SQLITE_BUSY|SQLITE_LOCKED)$/.test(error.code || '')) return undefined;
    throw error;
  }
}
function canonical({ config, configPath, args, entryScript }, generation) {
  if (process.platform !== 'darwin' || config?.branch !== 'master' || config.report?.key !== 'package-cd:agle' ||
      !path.isAbsolute(config.stateDirectory || '') || path.resolve(config.stateDirectory) !== config.stateDirectory ||
      !Array.isArray(config.targets) || !config.targets.length || config.targets.length > 32 ||
      !path.isAbsolute(configPath || '') || path.resolve(configPath) !== configPath || entryScript !== script ||
      !Array.isArray(args) || args.length !== (generation ? 4 : 2) || args[0] !== '--config' || args[1] !== configPath ||
      generation && (args[2] !== '--controller-generation' || !uuid.test(args[3] || ''))) throw Error('Canonical external Mac Package CD invocation required');
  const configBytes = bytes(configPath, 1024 * 1024, false);
  if (JSON.stringify(JSON.parse(configBytes)) !== JSON.stringify(config)) throw Error('Original Package CD configuration changed');
  const owners = [...new Set(config.targets.filter(target => !target.platform || target.platform === 'darwin').map(canonicalPackageOwner))];
  if (!owners.length || owners.length > 6) throw Error('Original native package owners required');
  return { configSha256: digest(configBytes), owners };
}
function repository(config) {
  const target = config.targets.find(target => target.package === 'packages/public-api' && (!target.platform || target.platform === 'darwin'));
  if (!target) throw Error('Original Public API repository required');
  directory(target.directory, false);
  const common = git(target.directory, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  if (path.basename(common) !== '.git' || /\/release-tooling\/runner-[a-f0-9]{40}\/source\/\.git$/.test(common)) throw Error('Durable original controller repository required');
  const repo = path.dirname(common); directory(repo, false); directory(common, false);
  if (git(repo, ['rev-parse', '--show-toplevel']) !== repo || git(repo, ['rev-parse', '--path-format=absolute', '--git-common-dir']) !== common ||
      !['https://github.com/Aglit-AI/monorepo.git', 'git@github.com:Aglit-AI/monorepo.git', 'ssh://git@github.com/Aglit-AI/monorepo.git'].includes(git(repo, ['remote', 'get-url', 'origin']))) throw Error('Original controller repository binding changed');
  return { directory: repo, common };
}
async function master(repo) {
  const { stdout } = await exec('git', ['ls-remote', '--exit-code', 'origin', 'refs/heads/master'],
    { cwd: repo.directory, encoding: 'utf8', timeout: 15000, maxBuffer: 1024, env: gitEnv() });
  const match = /^([a-f0-9]{40})\trefs\/heads\/master$/.exec(stdout.trim());
  if (!match) throw Error('Integrated controller source unavailable');
  return match[1];
}
function closureHash(repo, source) {
  if (!sha.test(source || '')) throw Error('Exact integrated controller source required');
  return digest(git(repo.directory, ['ls-tree', '-r', '--full-tree', source, '--', ...closure]));
}
function ancestor(repo, previous, next) {
  if (!sha.test(previous || '') || !sha.test(next || '')) throw Error('Exact controller ancestry required');
  git(repo.directory, ['merge-base', '--is-ancestor', previous, next]);
}
// Read-only compatibility for generations prepared by the exact expanded-profile
// controller. New preparation still writes only closureHash()'s current profile.
function historicalGenerationClosure(repo, record) {
  if (git(repo.directory, ['rev-parse', record.sourceCommit + ':packages/pipeline-app/scripts/package-cd-controller.cjs']) !== '9c857e5975e718a1dc961f1778c741b37fb948f4') return false;
  return digest(git(repo.directory, ['ls-tree', '-r', '--full-tree', record.sourceCommit, '--', ...closure,
    'packages/pipeline-app/src/package-publication.cjs', 'packages/pipeline-app/src/package-publication.d.cts',
    'packages/pipeline-app/src/package-publication.schema.json'])) === record.closureSha256;
}
function generation(record, pool, repo) {
  if (!record || record.version !== 1 || !uuid.test(record.id || '') || !sha.test(record.sourceCommit || '') || !/^[a-f0-9]{64}$/.test(record.closureSha256 || '') ||
      record.directory !== path.join(pool, 'generations', record.id, 'source') || record.repository !== repo.directory || record.common !== repo.common) throw Error('Selected controller generation binding unavailable');
  directory(path.dirname(record.directory)); directory(record.directory, false);
  if (git(record.directory, ['rev-parse', 'HEAD']) !== record.sourceCommit || git(record.directory, ['rev-parse', '--path-format=absolute', '--git-common-dir']) !== repo.common ||
      git(record.directory, ['status', '--porcelain', '--untracked-files=normal']) ||
      closureHash(repo, record.sourceCommit) !== record.closureSha256 && !historicalGenerationClosure(repo, record)) throw Error('Selected controller source changed');
  return record;
}
function assertLauncher(record, pool) {
  directory(pool);
  if (record.version !== 1 || record.hostname !== os.hostname() || record.uid !== process.getuid() || record.launcherBirth !== birth(record.launcherPid) ||
      !sha.test(record.sourceCommit || '') || !uuid.test(record.id || '') || typeof record.secretSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(record.secretSha256)) throw Error('Original launcher process required');
  process.kill(record.launcherPid, 0);
  const probe = lock(path.join(pool, 'launcher.sqlite'), true);
  if (probe) { probe.close(); throw Error('Actual launcher lease required'); }
}
/** Validate only the launcher's direct child, before main starts journals or
 * dispatch. Internal reserved/worker descendants never carry this secret. */
function validateInvocation(options) {
  const binding = canonical(options, true), { config, configPath, args } = options;
  const pool = path.join(config.stateDirectory, 'controllers'), file = path.join(pool, 'active.json');
  directory(config.stateDirectory); directory(pool);
  const record = read(file), secret = process.env[invocationEnv];
  if (record.id !== args[3] || record.configPath !== configPath || record.configSha256 !== binding.configSha256 || record.launcherPid !== process.ppid ||
      record.directory !== root || record.node !== process.execPath || !/^[a-f0-9]{64}$/.test(secret || '') ||
      !timingSafeEqual(Buffer.from(digest(secret)), Buffer.from(record.secretSha256 || ''))) throw Error('Original controller invocation required');
  assertLauncher(record, pool);
  const repo = repository(config);
  generation(record, pool, repo);
  delete process.env[invocationEnv];
  let sourceRetention, sourceCoordination;
  try {
    const sourceRole = require('../../../scripts/deploy/package-cd-controller-source-retention.cjs');
    sourceCoordination = async () => {
      await sourceRole.waitForCollector(config.stateDirectory);
      await sourceRetention?.beforeAdmission?.();
      await sourceRole.waitForCollector(config.stateDirectory);
    };
    sourceRetention = sourceRole.admit({ sourceRoot: root, record, pool, configPath,
      assertOriginal() { assertLauncher(record, pool); generation(record, pool, repo); if (digest(bytes(file)) !== digest(Buffer.from(JSON.stringify(record) + '\n'))) throw Error('Original controller source invocation changed'); },
      isQuiescent() { return readCapacityOwnership(config.stateDirectory, binding.owners).size === 0; },
    });
  } catch { console.error('Optional controller source retention deferred; original lock preserved.'); }
  return { args: args.slice(0, 2), waitForSourceCollector() { return sourceCoordination?.(); }, shouldStop() {
    try { assertLauncher(record, pool); return digest(bytes(file)) !== digest(Buffer.from(JSON.stringify(record) + '\n')); }
    catch { return true; }
  }, close(outcome) {
    try { sourceRetention?.close(outcome); }
    catch { console.error('Optional controller source retention deferred; original lock preserved.'); }
  } };
}
function assertNoInheritedLease() {
  if (process.env.AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID !== undefined || process.env.AGLIT_HEAVY_DEPLOY_RELEASE_SIGNAL_PATH !== undefined ||
      process.env.AGLIT_HEAVY_DEPLOY_LOCK_ROOT !== undefined && process.env.AGLIT_HEAVY_DEPLOY_LOCK_ROOT !== globalRoot) throw Error('Controller launcher must start outside heavy work');
}
async function prepare({ config, configPath, pool, repo, sourceCommit, configSha256, launcherBirth, previous }) {
  const capacity = storage.configuration(config.targets[0].directory, config.stateDirectory);
  storage.assertCapacity(capacity);
  const id = randomUUID(), home = path.join(pool, 'generations', id), request = path.join(home, 'prepare.json');
  fs.mkdirSync(path.dirname(home), { recursive: true, mode: 0o700 }); directory(path.dirname(home));
  fs.mkdirSync(home, { mode: 0o700 }); directory(home);
  exclusive(request, { version: 1, id, hostname: os.hostname(), uid: process.getuid(), launcherPid: process.pid, launcherBirth,
    configPath, configSha256, sourceCommit, previous: previous?.sourceCommit, repository: repo.directory, common: repo.common, createdAt: Date.now() });
  try {
    await storage.run(process.execPath, [heavy, '--label', 'package-cd-controller-update', '--wait-ms', '60000', '--', process.execPath, __filename, '--prepare', request],
      { cwd: root, stdio: 'inherit', shell: false, env: { ...process.env, AGLIT_HEAVY_DEPLOY_LOCK_ROOT: globalRoot } }, capacity);
  } catch(error) {
    try {
      const failure=preparationFailure(path.join(home,'failure.json'),{id,sourceCommit});
      console.error(JSON.stringify(failure));
      if(failure.capacityReason&&!error.capacityReason)error.capacityReason=failure.capacityReason;
      // Inner diagnostics can add uncertainty, never weaken outer native custody.
      if(failure.nativeClosureUnconfirmed===true)error.nativeClosureUnconfirmed=true;
      if(failure.packageCommandStarted===true)error.packageCommandStarted=true;
      if(failure.packageCommandClosed===false)error.packageCommandClosed=false;
    } catch { /* Missing/invalid private diagnostics never grant admission. */ }
    throw error;
  }
  const selected = generation(read(path.join(home, 'ready.json')), pool, repo);
  if (selected.sourceCommit !== sourceCommit || selected.configSha256 !== configSha256 || selected.configPath !== configPath) throw Error('Prepared controller binding changed');
  return selected;
}
async function prepareCommand(requestFile) {
  let step = 'request-binding',failureContext;
  const started=Date.now();
  try {
  const record = read(requestFile), config = JSON.parse(bytes(record.configPath, 1024 * 1024, false));
  const pool = path.join(config.stateDirectory, 'controllers'), home = path.join(pool, 'generations', record.id), repo = repository(config);
  canonical({ config, configPath: record.configPath, args: ['--config', record.configPath], entryScript: script }, false);
  directory(config.stateDirectory); directory(pool); directory(path.join(pool, 'generations')); directory(home);
  if (requestFile !== path.join(home, 'prepare.json') || record.version !== 1 || !uuid.test(record.id || '') || record.hostname !== os.hostname() || record.uid !== process.getuid() ||
      !sha.test(record.sourceCommit || '') || record.configSha256 !== digest(bytes(record.configPath, 1024 * 1024, false)) ||
      record.repository !== repo.directory || record.common !== repo.common || record.launcherBirth !== birth(record.launcherPid) || !Number.isSafeInteger(record.createdAt) || record.createdAt > Date.now()) throw Error('Original controller preparation binding required');
  failureContext={home,record};
  step = 'native-lease';
  const leaseRoot = process.env.AGLIT_HEAVY_DEPLOY_LOCK_ROOT, invocations = path.join(globalRoot, 'build-invocations');
  if (leaseRoot !== globalRoot && (typeof leaseRoot !== 'string' || !path.isAbsolute(leaseRoot) || path.resolve(leaseRoot) !== leaseRoot ||
      path.dirname(leaseRoot) !== invocations || !uuid.test(path.basename(leaseRoot)))) throw Error('Actual original controller preparation lease required');
  directory(globalRoot, false);
  if (leaseRoot !== globalRoot) { directory(invocations, false); directory(leaseRoot, false); }
  directory(path.join(leaseRoot, 'build.lease'), false);
  const owner = JSON.parse(bytes(path.join(leaseRoot, 'build.lease/owner.json'), 16384, false)), ownerPid = Number(process.env.AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID);
  if (ownerPid !== process.ppid || owner.pid !== ownerPid || owner.label !== 'package-cd-controller-update' ||
      owner.family !== 'build' || owner.hostname !== os.hostname() || owner.cwd !== root || !Number.isFinite(Date.parse(owner.startedAt)) || Date.parse(owner.startedAt) < record.createdAt) throw Error('Actual original controller preparation lease required');
  const parent = execFileSync('/bin/ps', ['-p', String(ownerPid), '-o', 'ppid='], { encoding: 'utf8', timeout: 5000, maxBuffer: 1024 }).trim();
  if (parent !== String(record.launcherPid)) throw Error('Actual launcher ancestor required');
  const probe = lock(path.join(pool, 'launcher.sqlite'), true);
  if (probe) { probe.close(); throw Error('Original launcher lease unavailable'); }
  const capacity = storage.configuration(config.targets[0].directory, config.stateDirectory);
  // Fetch only this observed integrated commit, under its actual native lease and
  // the same native capacity/watch protocol as every package command.
  step = 'git-fetch';
  await storage.run('git', ['-c', 'core.commitGraph=false', 'fetch', '--no-tags', '--no-auto-maintenance', '--no-recurse-submodules', 'origin', record.sourceCommit], { cwd: repo.directory, stdio: 'ignore', shell: false, env: gitEnv() }, capacity);
  step = 'integrated-source';
  if (git(repo.directory, ['rev-parse', 'FETCH_HEAD']) !== record.sourceCommit || await master(repo) !== record.sourceCommit) throw Error('Observed integrated controller source changed');
  if (record.previous) ancestor(repo, record.previous, record.sourceCommit);
  const source = path.join(home, 'source'), included = materialize.filter(name => git(repo.directory, ['ls-tree', record.sourceCommit, '--', name]));
  const argv = [path.join(root, 'scripts/dev/create-task-worktree.py'), source, '--repo', repo.directory, '--branch', 'codex/package-cd-controller-' + record.id, '--base', record.sourceCommit,
    '--diagnostics-file',path.join(home,'source-helper-failure.json')];
  for (const name of included) argv.push('--include', name);
  step = 'source-worktree';
  // This admitted source-writing operation needs missing blobs in a partial
  // clone. Keep controller metadata probes no-fetch; retain native admission.
  await storage.run('/usr/bin/python3', argv, { cwd: repo.directory, stdio: 'ignore', shell: false, env: { ...gitEnv(), GIT_NO_LAZY_FETCH: '0' } }, capacity);
  step = 'source-lock';
  git(repo.directory,['worktree','lock','--reason','Persistent Package CD controller generation',source]);
  step = 'source-readback';
  const ready = { ...record, directory: source, closureSha256: closureHash(repo, record.sourceCommit) };
  generation(ready, pool, repo);
  exclusive(path.join(home, 'ready.json'), ready);
  } catch(error) {
    const flags=Object.fromEntries(['packageCommandStarted','packageCommandClosed','nativeClosureUnconfirmed'].map(key=>[key,typeof error[key]==='boolean'?error[key]:null]));
    const capacityReason=capacityReasons.has(error.capacityReason)?error.capacityReason:null;
    if(failureContext)try {
      let helper=null;
      try{helper=taskDiagnostic(path.join(failureContext.home,'source-helper-failure.json'));}catch{}
      exclusive(path.join(failureContext.home,'failure.json'),{kind:'aglit-package-cd-source-failure-v1',id:failureContext.record.id,sourceCommit:failureContext.record.sourceCommit,
        step,elapsedMs:Math.max(0,Math.min(3600000,Date.now()-started)),helper,capacityReason,
        code:typeof error.code==='string'&&/^[A-Z][A-Z0-9_]{0,63}$/.test(error.code)?error.code:null,...flags});
    }catch{ /* Preserve original capacity/custody failure if diagnostics cannot be saved. */ }
    throw Object.assign(Error('Package CD controller source preparation held at ' + step + '.'),capacityReason?{capacityReason}:{},
      Object.fromEntries(Object.entries(flags).filter(([,value])=>value!==null)));
  }
}
async function status(config, publishStatus) {
  if (typeof publishStatus !== 'function') return;
  fs.mkdirSync(config.stateDirectory, { recursive: true, mode: 0o700 }); directory(config.stateDirectory);
  const singleton = lock(path.join(config.stateDirectory, 'runner-lock.sqlite'));
  if (!singleton) return;
  try { await publishStatus(); }
  catch { console.error('Package CD controller status unavailable; no new work admitted.'); }
  finally { singleton.close(); }
}
/** Stable LaunchAgent entry. It owns no package commands and never changes the
 * operator config, retained attempts, package sources or launchd definition. */
async function runController(options) {
  const { config, configPath, args, entryScript, publishStatus, shouldStop = () => false } = options;
  const binding = canonical({ config, configPath, args, entryScript }, false);
  assertNoInheritedLease();
  let launcher, requestDrain, stopping = false, step = 'native-capacity';
  const stop = () => { stopping = true; requestDrain?.(); };
  process.on('SIGTERM', stop); process.on('SIGINT', stop);
  try {
    storage.assertCapacity(storage.configuration(config.targets[0].directory, config.stateDirectory));
    fs.mkdirSync(config.stateDirectory, { recursive: true, mode: 0o700 }); directory(config.stateDirectory);
    step = 'launcher-custody';
    const pool = path.join(config.stateDirectory, 'controllers'); fs.mkdirSync(pool, { mode: 0o700, recursive: true }); directory(pool);
    launcher = lock(path.join(pool, 'launcher.sqlite'));
    if (!launcher) return { exitCode: 0 };
    const activeFile = path.join(pool, 'active.json'), selectedFile = path.join(pool, 'selected.json');
    if (!absent(activeFile)) throw Error('Prior controller custody remains unresolved');
    step = 'repository-binding';
    const repo = repository(config), launcherBirth = birth(process.pid);
    let selected = absent(selectedFile) ? undefined : generation(read(selectedFile), pool, repo);
    const stopped = () => stopping || shouldStop();
    do {
      if (stopped()) return { exitCode: 0 };
      step = 'source-observation';
      let observed;
      try { observed = await master(repo); }
      catch { if (!selected) throw Error('Integrated controller source unavailable'); }
      let needsPreparation = !selected || selected.configPath !== configPath || selected.configSha256 !== binding.configSha256;
      if (selected && observed && observed !== selected.sourceCommit) {
        try {
          ancestor(repo, selected.sourceCommit, observed);
          needsPreparation = needsPreparation || closureHash(repo, observed) !== selected.closureSha256;
        } catch { needsPreparation = true; }
      }
      if (needsPreparation) {
        if (!observed) throw Error('Integrated controller source unavailable');
        step = 'source-preparation';
        const singleton = lock(path.join(config.stateDirectory, 'runner-lock.sqlite'));
        if (!singleton) return { exitCode: 0 };
        try {
          if (readCapacityOwnership(config.stateDirectory, binding.owners).size) throw Error('Prior package custody remains unresolved');
          selected = await prepare({ config, configPath, pool, repo, sourceCommit: observed, configSha256: binding.configSha256, launcherBirth, previous: selected });
          replace(selectedFile, selected);
        } finally { singleton.close(); }
      }
      if (stopped()) return { exitCode: 0 };
      if (digest(bytes(configPath, 1024 * 1024, false)) !== binding.configSha256) throw Error('Original controller configuration changed');
      generation(selected, pool, repo);
      step = 'controller-start';
      const secret = randomBytes(32).toString('hex'), record = { ...selected, configPath, configSha256: binding.configSha256,
        launcherPid: process.pid, launcherBirth, node: process.execPath, secretSha256: digest(secret) };
      exclusive(activeFile, record);
      let child, completed = false, drain = false, updatePending = false, code;
      try {
        child = spawn(process.execPath, [path.join(selected.directory, 'packages/pipeline-app/scripts/package-cd.cjs'), '--config', configPath, '--controller-generation', selected.id],
          { cwd: selected.directory, stdio: 'inherit', shell: false, env: { ...process.env, [invocationEnv]: secret } });
        const closed = new Promise((resolve, reject) => {
          child.once('error', () => reject(Error('Selected controller could not start')));
          child.once('close', (exitCode, signal) => { completed = true; code = signal ? 1 : exitCode ?? 1; resolve(); });
        });
        const drainChild = () => { if (!drain) { drain = true; child.kill('SIGTERM'); } };
        requestDrain = drainChild;
        while (!completed) {
          if (!drain && stopped()) drainChild();
          let timer;
          try { await Promise.race([closed, new Promise(resolve => { timer = setTimeout(resolve, Math.min(config.intervalSeconds, 60) * 1000); })]); }
          finally { clearTimeout(timer); }
          if (completed || drain || updatePending) continue;
          try {
            const newest = await master(repo);
            if (newest !== selected.sourceCommit) {
              // Keep the current immutable dispatcher admitting independent
              // package lanes. A source upgrade is not an operator stop: the
              // finite pass closes naturally once its package queues settle.
              // Missing objects defer comparison until that normal closure.
              ancestor(repo, selected.sourceCommit, newest);
              if (closureHash(repo, newest) !== selected.closureSha256 && !updatePending) {
                updatePending = true;
                console.log('Package CD controller update pending; independent package lanes continue.');
              }
            }
          } catch { /* Preserve this selected generation on transport/object failure. */ }
        }
        await closed;
        requestDrain = undefined;
        step = 'controller-closure';
        const singleton = lock(path.join(config.stateDirectory, 'runner-lock.sqlite'));
        if (!singleton) throw Error('Controller singleton closure remains unresolved');
        try {
          if (readCapacityOwnership(config.stateDirectory, binding.owners).size || digest(bytes(activeFile)) !== digest(Buffer.from(JSON.stringify(record) + '\n'))) throw Error('Controller package custody remains unresolved');
          fs.unlinkSync(activeFile);
        } finally { singleton.close(); }
      } catch { throw Error('Controller custody remains unresolved; no replacement started'); }
      if (stopped() || !updatePending) return { exitCode: code };
      // Only a positively closed old controller can admit another generation.
    } while (true);
  } catch (error) {
    console.error(error.capacityReason ? 'Package CD controller waiting for native capacity.' : 'Package CD controller update held at ' + step + '; preserving its selected generation.');
    try { await status(config, publishStatus); }
    catch { console.error('Package CD controller status unavailable; no new work admitted.'); }
    return { exitCode: error.capacityReason ? 0 : 1 };
  } finally {
    requestDrain = undefined;
    process.off('SIGTERM', stop); process.off('SIGINT', stop);
    launcher?.close();
  }
}
if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length !== 2 || args[0] !== '--prepare' || !path.isAbsolute(args[1])) { console.error('Invalid internal controller preparation invocation'); process.exitCode = 1; }
  else prepareCommand(args[1]).catch(error => {
    const message = /^Package CD controller source preparation held at (?:request-binding|native-lease|git-fetch|integrated-source|source-worktree|source-lock|source-readback)\.$/.test(error.message || '') ? error.message : 'Package CD controller source preparation held.';
    console.error(message); process.exitCode = 1;
  });
}
module.exports = { runController, validateInvocation };
