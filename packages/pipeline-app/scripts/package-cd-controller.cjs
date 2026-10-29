'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash, timingSafeEqual, randomUUID, randomBytes } = require('node:crypto');
const { execFileSync, spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const storage = require('./package-cd-storage.cjs');
const { readCapacityOwnership } = require('./package-cd-capacity-status.cjs');
const { canonicalPackageOwner, acquirePackageLane } = require('./package-cd-dispatcher.cjs');
const root = path.resolve(__dirname, '../../..');
const script = path.join(__dirname, 'package-cd.cjs');
const globalRoot = path.join(os.homedir(), '.aglit-ai/deploy/aglit-ai/.deploy-locks');
const invocationEnv = 'AGLIT_PACKAGE_CD_CONTROLLER_INVOCATION';
const watcherEnv = 'AGLIT_PACKAGE_CD_INSTALLED_WATCHER';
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
function absent(file) { try { fs.lstatSync(file); return false; } catch (error) { if (error.code === 'ENOENT') return true; throw error; } }
function birth(pid) {
  if (!Number.isSafeInteger(pid) || pid < 2) throw Error('Actual controller process required');
  return execFileSync('/bin/ps', ['-p', String(pid), '-o', 'lstart='], { encoding: 'utf8', timeout: 5000, maxBuffer: 1024, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}
function occurrence(pid) {
  const value=JSON.parse(execFileSync('/usr/bin/python3',[path.join(root,'scripts/deploy/package-output-native-occurrence.py'),String(pid)],
    {encoding:'utf8',timeout:5000,maxBuffer:4096,stdio:['ignore','pipe','pipe'],env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}}));
  if(value.pid!==pid||value.uid!==process.getuid()||!Number.isSafeInteger(value.ppid)||!Number.isSafeInteger(value.pgid)||!/^[1-9][0-9]*$/.test(value.startSeconds)||!/^[0-9]{1,6}$/.test(value.startMicroseconds))throw Error('Original native watcher occurrence unavailable');
  return value;
}
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
function exclusive(file,value){const fd=fs.openSync(file,'wx',0o600);try{fs.writeFileSync(fd,value);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}const parent=fs.openSync(path.dirname(file),fs.constants.O_RDONLY);try{fs.fsyncSync(parent);}finally{fs.closeSync(parent);}}
function quiescent(config,owners) {
  const singleton=lock(path.join(config.stateDirectory,'runner-lock.sqlite'),true),lanes=[];
  if(!singleton)throw Error('Original watcher runner remains occupied');
  try{
    for(const owner of owners){const lane=acquirePackageLane(config.stateDirectory,owner);if(lane.busy)throw Error('Original watcher package lane remains occupied');lanes.push(lane);}
    if(readCapacityOwnership(config.stateDirectory,owners).size)throw Error('Original watcher native command custody remains held');
    return {close(){for(const lane of lanes.reverse())lane.close();singleton.close();}};
  }catch(error){for(const lane of lanes.reverse())lane.close();singleton.close();throw error;}
}
/** Only the installed launcher's direct private IPC child can attest a drain.
 * Business failures retain their exit code; they do not fabricate native holds. */
function validateInstalledWatcher({config,configPath,args,entryScript}) {
  const binding=canonical({config,configPath,args:args.slice(0,2),entryScript},false);
  if(args.length!==3||args[2]!=='--watch'||typeof process.send!=='function'||!process.connected)throw Error('Original direct watcher IPC required');
  const pool=path.join(config.stateDirectory,'controllers'),file=path.join(pool,'watcher-active.json'),terminal=path.join(pool,'watcher-terminal.json');
  directory(pool);const original=bytes(file),record=JSON.parse(original),secret=process.env[watcherEnv];delete process.env[watcherEnv];
  if(Object.keys(record).sort().join(',')!=='configPath,configSha256,createdAt,directory,hostname,id,kind,launcherBirth,launcherNative,launcherPid,node,secretSha256,sourceCommit,uid,version'||record.kind!=='aglit-package-cd-installed-watcher-v2'||record.version!==2||!uuid.test(record.id||'')||record.launcherPid!==process.ppid||record.directory!==root||record.node!==process.execPath||record.configPath!==configPath||record.configSha256!==binding.configSha256||record.hostname!==os.hostname()||record.uid!==process.getuid()||!/^[a-f0-9]{64}$/.test(secret||'')||digest(secret)!==record.secretSha256||!equal(occurrence(process.ppid),record.launcherNative)||git(root,['rev-parse','HEAD'])!==record.sourceCommit||!absent(terminal))throw Error('Original installed watcher source/parent binding differs');
  const launcher=lock(path.join(pool,'launcher.sqlite'),true);if(launcher){launcher.close();throw Error('Original installed launcher lease required');}
  const child=occurrence(process.pid);let draining=false,invalid=false;
  const message=value=>{
    if(!value||Object.keys(value).sort().join(',')!=='kind,watcherSha256'||value.kind!=='aglit-installed-watcher-drain-v1'||value.watcherSha256!==digest(original)){invalid=true;draining=true;}
    else draining=true;
    // Reuse the existing watcher and reservation SIGTERM handlers. This is an
    // authenticated private parent message, not a signal to arbitrary work.
    process.emit('SIGTERM');
  };
  const disconnected=()=>{invalid=true;draining=true;process.emit('SIGTERM');};
  process.on('message',message);
  process.on('disconnect',disconnected);
  process.send({kind:'aglit-installed-watcher-admitted-v1',watcherSha256:digest(original),child});
  return {shouldStop:()=>draining||!process.connected,async close(outcome){
    let held;
    try{
      if(!outcome.returned||!draining||invalid||!Number.isInteger(outcome.exitCode)||!process.connected||!equal(occurrence(process.pid),child)||!equal(occurrence(process.ppid),record.launcherNative)||!bytes(file).equals(original))throw Error('Original watcher drain has no positive terminal proof');
      held=quiescent(config,binding.owners);
      const value={kind:'aglit-installed-watcher-closed-v1',version:1,watcherSha256:digest(original),child,exitCode:outcome.exitCode,returned:true,drained:true,owners:binding.owners};
      const encoded=Buffer.from(JSON.stringify(value)+'\n');exclusive(terminal,encoded);
      await new Promise((resolve,reject)=>process.send({kind:'aglit-installed-watcher-terminal-v1',watcherSha256:digest(original),terminalSha256:digest(encoded)},error=>error?reject(error):resolve()));
    }catch{console.error('Installed watcher terminal custody unavailable; original intent preserved.');}
    finally{held?.close();process.off('message',message);process.off('disconnect',disconnected);if(process.connected)process.disconnect();}
  }};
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
function closureHash(repo, source) {
  if (!sha.test(source || '')) throw Error('Exact integrated controller source required');
  return digest(git(repo.directory, ['ls-tree', '-r', '--full-tree', source, '--', ...closure]));
}
// Read-only compatibility for generations prepared by the exact expanded-profile
// controller. These readers preserve historical custody without creating sources.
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
async function status(config, publishStatus) {
  if (typeof publishStatus !== 'function') return;
  fs.mkdirSync(config.stateDirectory, { recursive: true, mode: 0o700 }); directory(config.stateDirectory);
  const singleton = lock(path.join(config.stateDirectory, 'runner-lock.sqlite'));
  if (!singleton) return;
  try { await publishStatus(); }
  catch { console.error('Package CD controller status unavailable; no new work admitted.'); }
  finally { singleton.close(); }
}
/** The installed/configured entry owns one watcher. Controller updates belong
 * to installed application/operator delivery, never a master-commit worktree. */
async function runController(options) {
  const { config, configPath, args, entryScript, publishStatus, shouldStop = () => false } = options;
  const binding = canonical({ config, configPath, args, entryScript }, false);
  assertNoInheritedLease();
  let launcher, singleton, child, closed, completed = false, stopping = false, drain = false, code = 1, watcherSha256,admitted,terminalMessage,ipcInvalid=false,childSignal;
  const drainChild = () => { if (child && !completed && !drain) { drain = true;if(child.connected)child.send({kind:'aglit-installed-watcher-drain-v1',watcherSha256},error=>{if(error)ipcInvalid=true;});else ipcInvalid=true; } };
  const stop = () => { stopping = true; drainChild(); };
  process.on('SIGTERM', stop); process.on('SIGINT', stop);
  try {
    fs.mkdirSync(config.stateDirectory, { recursive: true, mode: 0o700 }); directory(config.stateDirectory);
    const pool = path.join(config.stateDirectory, 'controllers');
    fs.mkdirSync(pool, { mode: 0o700, recursive: true }); directory(pool);
    launcher = lock(path.join(pool, 'launcher.sqlite'));
    if (!launcher) return { exitCode: 0 };
    const watcherFile = path.join(pool, 'watcher-active.json');
    const terminalFile=path.join(pool,'watcher-terminal.json');
    if (!absent(path.join(pool, 'active.json')) || !absent(watcherFile)||!absent(terminalFile)) throw Error('Prior controller custody remains unresolved');
    singleton = lock(path.join(config.stateDirectory, 'runner-lock.sqlite'));
    if (!singleton) return { exitCode: 0 };
    if (readCapacityOwnership(config.stateDirectory, binding.owners).size) throw Error('Prior package custody remains unresolved');
    const source = git(root, ['rev-parse', 'HEAD']);
    if (!sha.test(source) || git(root, ['status', '--porcelain', '--untracked-files=normal'])) throw Error('Installed controller entry changed');
    singleton.close(); singleton = undefined;
    if (stopping || shouldStop()) return { exitCode: 0 };
    try { storage.assertCapacity(storage.configuration(config.targets[0].directory, config.stateDirectory)); }
    catch (error) {
      if (error.capacityReason !== 'low-space') throw error;
      // One nonallocating recovery opportunity, under the existing runner,
      // all-package/native custody and collector guards, before refusing work.
      await require('./package-cd-output-maintenance.cjs').runClosedOutputMaintenance({config,shouldStop:()=>stopping||shouldStop()});
      if (stopping || shouldStop()) return { exitCode: 0 };
      storage.assertCapacity(storage.configuration(config.targets[0].directory, config.stateDirectory));
      if (digest(bytes(configPath, 1024 * 1024, false)) !== binding.configSha256 ||
          git(root, ['rev-parse', 'HEAD']) !== source || git(root, ['status', '--porcelain', '--untracked-files=normal'])) throw Error('Installed controller entry changed');
    }
    // Persist before spawning: a launcher crash must never let its surviving
    // watcher be replaced merely because the launcher SQLite lock was released.
    // Unknown/interrupted intents require original-owner reconciliation.
    const secret=randomBytes(32).toString('hex');
    const watcherBytes = Buffer.from(JSON.stringify({ kind: 'aglit-package-cd-installed-watcher-v2', version: 2,id:randomUUID(),secretSha256:digest(secret),launcherNative:occurrence(process.pid),
      hostname: os.hostname(), uid: process.getuid(), launcherPid: process.pid, launcherBirth: birth(process.pid),
      configPath, configSha256: binding.configSha256, directory: root, sourceCommit: source, node: process.execPath, createdAt: Date.now() }) + '\n');
    watcherSha256=digest(watcherBytes);
    const intentFd = fs.openSync(watcherFile, 'wx', 0o600);
    try { fs.writeFileSync(intentFd, watcherBytes); fs.fsyncSync(intentFd); } finally { fs.closeSync(intentFd); }
    const poolFd = fs.openSync(pool, fs.constants.O_RDONLY);
    try { fs.fsyncSync(poolFd); } finally { fs.closeSync(poolFd); }
    // --watch uses the existing reservation, package-owner and native-command
    // protocol. It cannot recurse into this exact two-argument launcher.
    child = spawn(process.execPath, [script, '--config', configPath, '--watch'],
      { cwd: root, stdio: ['inherit','inherit','inherit','ipc'], shell: false, env: { ...process.env,[watcherEnv]:secret } });
    child.on('message',value=>{
      try{
        if(!value||JSON.stringify(value).length>4096||value.watcherSha256!==watcherSha256)throw Error('Unknown watcher IPC');
        if(value.kind==='aglit-installed-watcher-admitted-v1'&&Object.keys(value).sort().join(',')==='child,kind,watcherSha256'&&!admitted){const actual=occurrence(child.pid);if(!equal(actual,value.child)||actual.ppid!==process.pid)throw Error('Original direct child differs');admitted=value.child;}
        else if(value.kind==='aglit-installed-watcher-terminal-v1'&&Object.keys(value).sort().join(',')==='kind,terminalSha256,watcherSha256'&&admitted&&!terminalMessage&&/^[a-f0-9]{64}$/.test(value.terminalSha256))terminalMessage=value;
        else throw Error('Unknown watcher IPC');
      }catch{ipcInvalid=true;drainChild();}
    });
    closed = new Promise((resolve, reject) => {
      child.once('error', () => { completed = true; reject(Error('Installed controller could not start')); });
      child.once('close', (exitCode, signal) => { completed = true;childSignal=signal; code = signal ? 1 : exitCode ?? 1; resolve(); });
    });
    while (!completed) {
      if (stopping || shouldStop()) drainChild();
      let timer;
      try { await Promise.race([closed, new Promise(resolve => { timer = setTimeout(resolve, Math.min(config.intervalSeconds, 60) * 1000); })]); }
      finally { clearTimeout(timer); }
      if (completed || drain) continue;
      // An explicit installed-source/configuration update drains admitted work;
      // the original service owner can then start the updated entry normally.
      if (digest(bytes(configPath, 1024 * 1024, false)) !== binding.configSha256 ||
          git(root, ['rev-parse', 'HEAD']) !== source || git(root, ['status', '--porcelain', '--untracked-files=normal'])) drainChild();
    }
    await closed;
    // The watch loop retains business exit 1 after an ordinary failed build.
    // Only its private positive drain proof plus this original child join can
    // distinguish that outcome from unresolved native command custody.
    if(!drain||ipcInvalid||childSignal||!admitted||!terminalMessage)throw Error('Installed watcher closure remains unresolved');
    const terminalBytes=bytes(terminalFile),terminal=JSON.parse(terminalBytes);
    if(digest(terminalBytes)!==terminalMessage.terminalSha256||!equal(terminal,{kind:'aglit-installed-watcher-closed-v1',version:1,watcherSha256,child:admitted,exitCode:code,returned:true,drained:true,owners:binding.owners}))throw Error('Original watcher terminal proof differs');
    const held=quiescent(config,binding.owners);
    try{if(!bytes(watcherFile).equals(watcherBytes)||!bytes(terminalFile).equals(terminalBytes))throw Error('Original watcher custody changed');fs.unlinkSync(terminalFile);fs.unlinkSync(watcherFile);}finally{held.close();}
    const closureFd = fs.openSync(pool, fs.constants.O_RDONLY);
    try { fs.fsyncSync(closureFd); } finally { fs.closeSync(closureFd); }
    return { exitCode: 0,watcherExitCode:code };
  } catch (error) {
    drainChild();
    if (closed) await closed.catch(() => {});
    console.error(error.capacityReason ? 'Package CD controller waiting for native capacity.' : 'Installed Package CD controller held; preserving original state.');
    try { await status(config, publishStatus); }
    catch { console.error('Package CD controller status unavailable; no new work admitted.'); }
    return { exitCode: error.capacityReason ? 0 : 1 };
  } finally {
    singleton?.close();
    process.off('SIGTERM', stop); process.off('SIGINT', stop);
    launcher?.close();
  }
}
if (require.main === module) {
  console.error('Controller source preparation is unavailable; update the installed Pipeline entry.');
  process.exitCode = 1;
}
module.exports = { runController, validateInvocation,validateInstalledWatcher };
