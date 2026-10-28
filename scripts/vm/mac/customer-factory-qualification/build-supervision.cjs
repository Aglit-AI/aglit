'use strict';
// Build tooling only. No private credential, VM operation or native signer runs here.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHash, randomUUID } = require('node:crypto');
const { spawn, execFileSync } = require('node:child_process');
const { performance } = require('node:perf_hooks');
const root = path.resolve(__dirname, '../../../..');
const entry = path.join(__dirname, 'build.cjs');
const portableEntry = path.join(root, 'scripts/deploy/build-customer-mac-portable-git.cjs');
const recoveryEntry = path.join(__dirname, 'identify-recovery/build.cjs');
const continuationEntry = path.join(__dirname, 'identify-recovery/retained-notary-continuation.cjs');
const programs = new Map([
  [entry, Object.freeze({entry,relative:'scripts/vm/mac/customer-factory-qualification/build.cjs',flag:'--confirm-native-qualification-build',receipt:'aglit-customer-mac-factory-qualification-build-receipt-v2'})],
  [recoveryEntry, Object.freeze({entry:recoveryEntry,relative:'scripts/vm/mac/customer-factory-qualification/identify-recovery/build.cjs',flag:'--confirm-native-preserved-identify-build',receipt:'aglit-customer-mac-identify-recovery-signed-package-v1'})],
  [continuationEntry, Object.freeze({entry:continuationEntry,relative:'scripts/vm/mac/customer-factory-qualification/identify-recovery/retained-notary-continuation.cjs',flag:'--confirm-native-preserved-identify-notary',action:'--execute',receipt:'aglit-customer-mac-identify-notary-continuation-result-v1'})],
  [portableEntry, Object.freeze({entry:portableEntry,relative:'scripts/deploy/build-customer-mac-portable-git.cjs',flag:'--confirm-native-portable-git-build',receipt:'aglit-customer-mac-portable-git-build-receipt-v1'})],
]);
let workerProgram;
const diagnosticSchema = require('./build-diagnostic.schema.json');
let guardianStage = 'guardian-arguments';
const cacheCapacityMessage = 'Factory Electron cache admission requires explicit old-version maintenance: four vendor keys / 2 GiB logical; warm current inputs are preserved. No private cache fallback.\n';
function diagnosticFrame(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).sort().join(',') !== diagnosticSchema.required.slice().sort().join(',')) return false;
  return Object.entries(diagnosticSchema.properties).every(([name,rule]) => rule.const !== undefined ? value[name] === rule.const : rule.enum ? rule.enum.includes(value[name]) : value[name] === null || Number.isSafeInteger(value[name]) && value[name] >= rule.minimum && value[name] <= rule.maximum);
}
function diagnostic(error,stage,component) {
  const known = diagnosticSchema.properties.sourceFunction.enum;
  let sourceFunction = 'unknown', sourceLine = null;
  // Inspect only known source-frame names and integers; never serialize the
  // error message, filename/path, argument values or inherited environment.
  const frames = typeof error?.stack === 'string' ? error.stack.split('\n').slice(1,12) : [];
  for (const frame of frames) {
    const found = /\bat (?:Object\.)?([A-Za-z]+) \([^\r\n]*(?:build-supervision|build-customer-mac-portable-git|build)\.cjs:(\d+):\d+\)/.exec(frame);
    if (found && known.includes(found[1]) && found[1] !== 'unknown') { sourceFunction = found[1]; sourceLine = Number(found[2]); break; }
  }
  const result = { kind: diagnosticSchema.properties.kind.const, component, stage,
    errorClass: ['ENOENT','EACCES','EPERM','ENOTDIR','ESRCH'].includes(error?.code) ? error.code : error instanceof Error ? 'guard' : 'other', sourceFunction, sourceLine };
  if (!diagnosticFrame(result)) throw new Error('Closed native build failure classification required');
  return result;
}
async function reportBuildFailure(error,stage,component) {
  const frame = diagnostic(error,stage,component);
  if (component === 'parent') {
    if(stage==='qualification-electron-cache-capacity') process.stderr.write(cacheCapacityMessage);
    process.stderr.write(JSON.stringify(frame) + '\n'); return;
  }
  if (!process.connected || !process.channel || !process.send) return;
  // Keep the exact failed child alive until its parent admits native custody and
  // acknowledges this fixed failure frame. It never admits a build or receipt.
  await new Promise(resolve => {
    let done = false;
    const finish = () => { if (done) return; done = true; clearTimeout(timer); process.removeListener('message',received); process.removeListener('disconnect',finish); resolve(); };
    const received = value => { if (value && Object.keys(value).join(',') === 'kind' && value.kind === 'aglit-native-build-guard-diagnostic-ack-v1') finish(); };
    const timer = setTimeout(finish,5000); process.on('message',received); process.once('disconnect',finish);
    try { process.send(frame,error => { if (error) finish(); }); }
    catch { finish(); }
  });
  if (process.connected) process.disconnect();
}
const failure = () => new Error('Native qualification build supervision rejected; original inputs are preserved');
const need = value => { if (!value) throw failure(); };
const sourcePaths = Object.freeze([
  'scripts/deploy/with-heavy-deploy-lease.js',
  'scripts/deploy/heavy-deploy-lease-disk-admission.cjs',
  'scripts/deploy/package-output-lifecycle.cjs',
  'scripts/deploy/package-output-native-group.cjs',
  'scripts/deploy/package-output-native-occurrence.py',
  'scripts/deploy/package-receipt-files.cjs',
  'scripts/dev/low-resource-run.js',
  'scripts/dev/cpu-work-capacity.js',
  'scripts/dev/process-owner-watchdog.js',
]);
const uid = () => { need(process.platform === 'darwin' && process.arch === 'arm64' && process.getuid() > 0 && process.getuid() === process.geteuid()); return process.getuid(); };
const stamp = s => [s.dev,s.ino,s.uid,s.gid,s.mode,s.nlink,s.size,s.mtimeMs,s.ctimeMs].join(':');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
function ownedBytes(file, maximum = 1048576) {
  need(path.isAbsolute(file) && !/[\0\r\n]/.test(file)); const before = fs.lstatSync(file);
  need(before.isFile() && !before.isSymbolicLink() && before.uid === uid() && before.nlink === 1 &&
    !(before.mode & 0o022) && before.size > 0 && before.size <= maximum && fs.realpathSync(file) === file);
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    need(stamp(fs.fstatSync(fd)) === stamp(before)); const bytes = fs.readFileSync(fd);
    need(bytes.length === before.size && stamp(fs.fstatSync(fd)) === stamp(before) && stamp(fs.lstatSync(file)) === stamp(before)); return bytes;
  } finally { fs.closeSync(fd); }
}
const loadedSourceHash = process.platform==='darwin'&&process.arch==='arm64'?hash(ownedBytes(__filename)):null;
let frozenSources;
function sourcePins() {
  const git = args => {
    try { return execFileSync('/usr/bin/git',['--no-optional-locks','-c','core.fsmonitor=false','-C',root,...args],{
      env:{PATH:'/usr/bin:/bin:/usr/sbin:/sbin',LANG:'C',LC_ALL:'C',GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_SYSTEM:'/dev/null',GIT_CONFIG_NOSYSTEM:'1',GIT_NO_LAZY_FETCH:'1',GIT_NO_REPLACE_OBJECTS:'1',GIT_TERMINAL_PROMPT:'0'},
      stdio:['ignore','pipe','pipe'],timeout:5000,maxBuffer:1048576}); } catch { throw failure(); }
  };
  const head=()=>git(['rev-parse','--verify','HEAD^{commit}']).toString('utf8').trim();
  const source=head();need(/^[a-f0-9]{40}$/.test(source));
  if(!frozenSources){
    need(git(['rev-parse','--show-toplevel']).toString('utf8').trim()===root);
    const self='scripts/vm/mac/customer-factory-qualification/build-supervision.cjs',pins={};
    for(const relative of [...sourcePaths,self]){
      const row=/^100(?:644|755) blob [a-f0-9]{40}\t(.+)$/.exec(git(['ls-tree',source,'--',relative]).toString('utf8').trim());
      need(row&&row[1]===relative);
      const bytes=git(['show',source+':'+relative]);need(bytes.length>0&&bytes.length<=1048576);pins[relative]=hash(bytes);
    }
    need(pins[self]===loadedSourceHash&&hash(ownedBytes(__filename))===loadedSourceHash&&head()===source);
    frozenSources=Object.freeze({source,pins:Object.freeze(pins)});
  }
  need(frozenSources.source===source&&hash(ownedBytes(__filename))===loadedSourceHash);
  return frozenSources.pins;
}
function directory(file, sharedTemporary = false) {
  const before = fs.lstatSync(file); need(before.isDirectory() && !before.isSymbolicLink() && fs.realpathSync(file) === file &&
    ((before.uid === uid() && !(before.mode & 0o022)) || (sharedTemporary && file === '/private/tmp' && before.uid === 0 && (before.mode & 0o7777) === 0o1777)));
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
  try { const held = fs.fstatSync(fd); const named = fs.lstatSync(file); need(held.dev === before.dev && held.ino === before.ino && named.dev === before.dev && named.ino === before.ino && named.uid === before.uid && named.mode === before.mode); }
  finally { fs.closeSync(fd); }
}
function native(command, args) {
  try { return execFileSync(command, args, { env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LANG: 'C', LC_ALL: 'C' },
    stdio: ['ignore','pipe','pipe'], timeout: 15000, maxBuffer: 65536 }).toString().trim(); } catch { throw failure(); }
}
function processRecord(pid, requireOwned = true) {
  need(Number.isSafeInteger(pid) && pid > 1); const text = native('/bin/ps', ['-ww','-p',String(pid),'-o','uid=,ppid=,pgid=,lstart=']);
  const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.{1,64})$/.exec(text); need(match && (!requireOwned || Number(match[1]) === uid()));
  return { pid, uid: Number(match[1]), parent: Number(match[2]), group: Number(match[3]), start: match[4] };
}
function sameProcess(a, b) { return a.pid === b.pid && a.uid === b.uid && a.parent === b.parent && a.group === b.group && a.start === b.start; }
function nativeArguments(pid) { return native('/bin/ps', ['-ww','-p',String(pid),'-o','args=']); }
function nativeCwd(pid) {
  const rows = native('/usr/sbin/lsof', ['-a','-p',String(pid),'-d','cwd','-Fn']).split('\n').filter(row => row.startsWith('n'));
  need(rows.length === 1); const cwd = rows[0].slice(1); directory(cwd); return cwd;
}
function scriptOf(pid) {
  // These canonical source paths have no whitespace; do not reinterpret shell quoting.
  const parts = nativeArguments(pid).split(/\s+/); need(parts.length >= 2 && path.basename(parts[0]) === path.basename(process.execPath) && !parts[1].startsWith('-'));
  const file = path.isAbsolute(parts[1]) ? parts[1] : path.resolve(nativeCwd(pid), parts[1]); need(!/\s/.test(file)); return file;
}
function canonicalWrapper(pid, relative) {
  const pins=sourcePins();need(sourcePaths.includes(relative));
  const before = processRecord(pid); const file = scriptOf(pid); need(path.basename(file) === path.basename(relative));
  need(hash(ownedBytes(file)) === pins[relative] && hash(ownedBytes(path.join(root, relative))) === pins[relative]);
  if (relative === 'scripts/deploy/with-heavy-deploy-lease.js') {
    const helper = 'scripts/deploy/heavy-deploy-lease-disk-admission.cjs';
    need(hash(ownedBytes(path.join(path.dirname(file), path.basename(helper)))) === pins[helper] &&
      hash(ownedBytes(path.join(root, helper))) === pins[helper]);
  }
  if (process.env.AGLIT_PACKAGE_OUTPUT_OPERATION !== undefined) {
    const deploy = relative.endsWith('low-resource-run.js') ? path.resolve(path.dirname(file),'../deploy') : path.dirname(file);
    for (const helper of ["scripts/deploy/package-output-lifecycle.cjs", "scripts/deploy/package-output-native-group.cjs", "scripts/deploy/package-output-native-occurrence.py", "scripts/deploy/package-receipt-files.cjs"]) {
      need(hash(ownedBytes(path.join(deploy,path.basename(helper)))) === pins[helper] &&
        hash(ownedBytes(path.join(root,helper))) === pins[helper]);
    }
  }
  const dev = path.basename(path.dirname(file)) === 'dev' ? path.dirname(file) : path.join(path.dirname(file),'../dev');
  for (const leaf of ['cpu-work-capacity.js', ...(relative.endsWith('low-resource-run.js') ? ['process-owner-watchdog.js'] : [])]) {
    const expected = 'scripts/dev/' + leaf; need(hash(ownedBytes(path.resolve(dev,leaf))) === pins[expected] && hash(ownedBytes(path.join(root,expected))) === pins[expected]);
  }
  need(sameProcess(before, processRecord(pid)));sourcePins();return before;
}
function lease(file) {
  const bytes = ownedBytes(file,65536); const text = bytes.toString();
  need((text.match(/"pid"\s*:/g) || []).length === 1); let result;
  try { result = JSON.parse(text); } catch { throw failure(); }
  need(result && typeof result === 'object' && !Array.isArray(result) && Number.isSafeInteger(result.pid) && result.pid > 1); return result;
}
function leasePid(file) {
  const before = fs.lstatSync(file); need(before.isFile() && !before.isSymbolicLink() && before.uid === uid() && before.nlink === 1 &&
    !(before.mode & 0o022) && before.size > 0 && before.size <= 65536 && fs.realpathSync(file) === file);
  const fd = fs.openSync(file,fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW); const prefix = Buffer.alloc(64);
  try {
    need(stamp(fs.fstatSync(fd)) === stamp(before)); const count = fs.readSync(fd,prefix,0,prefix.length,0);
    const pid = /^\{\s*"pid"\s*:\s*([1-9]\d*)\s*,/.exec(prefix.subarray(0,count).toString())?.[1];
    need(pid && stamp(fs.fstatSync(fd)) === stamp(before) && stamp(fs.lstatSync(file)) === stamp(before)); return Number(pid);
  } finally { prefix.fill(0); fs.closeSync(fd); }
}
function admitCanonicalQueues(repo) {
  need(repo === root && fs.realpathSync(repo) === repo && os.getPriority() === 19 && process.env.AGLIT_LOW_RESOURCE_ACTIVE === '1');
  const ancestors = new Set(); let pid = process.ppid;
  for (let count = 0; count < 32 && pid > 1 && !ancestors.has(pid); count++) { ancestors.add(pid); pid = processRecord(pid,false).parent; }
  const home = os.userInfo().homedir; directory(home);
  const deployment = path.join(home,'.aglit-ai/deploy/aglit-ai');
  const lane = process.env.AGLIT_PIPELINE_BUILD_LANE;
  // Pipeline retains its source/job binding. Other native producers carry an
  // independently owned invocation record, without machine CPU admission.
  if (process.argv[1] === path.join(root,'packages/host-app/scripts/compile.cjs') && process.env.AGLIT_LOW_RESOURCE_ALLOW_CONCURRENT === '1' &&
      process.env.AGLIT_PIPELINE_SOURCE === root && typeof lane === 'string' && path.isAbsolute(lane) &&
      path.basename(lane) === 'darwin-arm64-node'+process.versions.node.split('.')[0]+'-host-source-v4' && path.join(lane,'reusable-v1/source') === root) {
    directory(lane); const ownerFile = path.join(lane,'.build-lock/owner.json'), ownerBytes = ownedBytes(ownerFile,65536), owner = JSON.parse(ownerBytes);
    need(Object.keys(owner).sort().join(',') === 'jobId,pid,source' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(owner.jobId) &&
      /^[a-f0-9]{40}$/.test(owner.source) && Number.isSafeInteger(owner.pid) && ancestors.has(owner.pid) && native('/usr/bin/git',['-C',root,'rev-parse','HEAD']) === owner.source);
    const jobProcess = processRecord(owner.pid);
    const heavyRoot = path.join(deployment,'.deploy-locks/pipeline-builds',owner.jobId);
    need(process.env.AGLIT_HEAVY_DEPLOY_LOCK_ROOT === heavyRoot); directory(heavyRoot); directory(path.join(heavyRoot,'build.lease'));
    const heavyFile = path.join(heavyRoot,'build.lease/owner.json'), heavy = lease(heavyFile);
    need(heavy.family === 'build' && heavy.label === 'pipeline-host-'+owner.jobId && ancestors.has(heavy.pid) && Number(process.env.AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID) === heavy.pid);
    canonicalWrapper(heavy.pid,'scripts/deploy/with-heavy-deploy-lease.js');
    canonicalWrapper(process.ppid,'scripts/dev/low-resource-run.js');
    need(ownedBytes(ownerFile,65536).equals(ownerBytes) && sameProcess(jobProcess,processRecord(owner.pid)));
    sourcePins();
    return Object.freeze({heavyPid:heavy.pid,finitePid:process.ppid,finiteRoot:null,heavyRoot});
  }
  need(process.env.AGLIT_LOW_RESOURCE_LEASE_HELD === '1');
  need(process.env.AGLIT_DEPLOY_WORK_DIR === undefined || process.env.AGLIT_DEPLOY_WORK_DIR === deployment);
  const sharedHeavyRoot = path.join(deployment,'.deploy-locks');
  const heavyRoot = process.env.AGLIT_HEAVY_DEPLOY_LOCK_ROOT || sharedHeavyRoot;
  need(heavyRoot === sharedHeavyRoot || (path.dirname(path.dirname(heavyRoot)) === sharedHeavyRoot &&
    path.basename(path.dirname(heavyRoot)) === 'build-invocations' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(path.basename(heavyRoot))));
  directory(heavyRoot); directory(path.join(heavyRoot,'build.lease'));
  const heavyFile = path.join(heavyRoot,'build.lease/owner.json'); const heavyPid = leasePid(heavyFile);
  need(ancestors.has(heavyPid) && Number(process.env.AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID) === heavyPid);
  canonicalWrapper(heavyPid,'scripts/deploy/with-heavy-deploy-lease.js');
  const heavy = lease(heavyFile); need(heavy.family === 'build' && heavy.pid === heavyPid);
  const temporary = fs.realpathSync(native('/usr/bin/getconf',['DARWIN_USER_TEMP_DIR']));
  const finiteRoot = fs.realpathSync(process.env.AGLIT_LOW_RESOURCE_LOCK_ROOT || os.tmpdir());
  const finiteBase = path.dirname(finiteRoot);
  need(finiteRoot === temporary || finiteRoot === '/private/tmp' ||
    ((finiteBase === temporary || finiteBase === '/private/tmp') && /^aglit-work-invocation-[A-Za-z0-9]{6}$/.test(path.basename(finiteRoot))));
  directory(finiteRoot,true);
  let finitePid;
  for (const slot of [0,1]) {
    const folder = path.join(finiteRoot,`aglit-low-resource-${uid()}-${slot}.lock`);
    if (!fs.existsSync(folder)) continue;
    directory(folder); const file = path.join(folder,'owner.json'); const candidate = leasePid(file);
    // Never decode another queue owner's command arguments.
    if (ancestors.has(candidate)) { canonicalWrapper(candidate,'scripts/dev/low-resource-run.js'); finitePid = candidate; break; }
  }
  need(finitePid);sourcePins();return Object.freeze({ heavyPid: heavy.pid, finitePid, finiteRoot, heavyRoot });
}
function nativeEnvironment(notary) {
  const info = os.userInfo(); uid(); need(process.env.HOME === undefined || process.env.HOME === info.homedir);
  const env = { PATH: '/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin', LANG: 'C', LC_ALL: 'C',
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_NO_LAZY_FETCH: '1', GIT_OPTIONAL_LOCKS: '0',
    GOMAXPROCS: '1', RAYON_NUM_THREADS: '1', UV_THREADPOOL_SIZE: '1', NX_DAEMON: 'false' };
  if (process.env.HOME !== undefined) env.HOME = process.env.HOME;
  for (const key of ['USER','LOGNAME']) if (process.env[key] !== undefined) { need(process.env[key] === info.username); env[key] = process.env[key]; }
  // Darwin adds this CoreFoundation field even to an explicitly minimal child
  // environment. Keep its encoding fields bounded and bound its user to the
  // native principal; unrelated inherited aliases remain excluded.
  if (process.env.__CF_USER_TEXT_ENCODING !== undefined) {
    const encoding = /^0x([0-9a-f]{1,8}):0x[0-9a-f]{1,8}:0x[0-9a-f]{1,8}$/i.exec(process.env.__CF_USER_TEXT_ENCODING);
    need(encoding && Number.parseInt(encoding[1],16) === info.uid);
    env.__CF_USER_TEXT_ENCODING = process.env.__CF_USER_TEXT_ENCODING;
  }
  if (notary) { const profile = process.env.APPLE_NOTARY_PROFILE; need(typeof profile === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(profile)); env.APPLE_NOTARY_PROFILE = profile; }
  else env.PATH = '/usr/bin:/bin:/usr/sbin:/sbin';
  for (const key of ['TMPDIR','AGLIT_DEPLOY_WORK_DIR','AGLIT_HEAVY_DEPLOY_LOCK_ROOT','AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID',
    'AGLIT_LOW_RESOURCE_LOCK_ROOT','AGLIT_LOW_RESOURCE_ACTIVE','AGLIT_LOW_RESOURCE_LEASE_HELD','AGLIT_LOW_RESOURCE_SERIALIZE','AGLIT_LOW_RESOURCE_NICE']) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  // All other inherited aliases, including CSC_LINK/CSC_KEY_PASSWORD, Apple
  // passwords/API keys, NODE_OPTIONS and model/provider accounts, are dropped.
  return env;
}
function existingKeychainEnvironment() { return nativeEnvironment(true); }
function workerEnvironment(program) { return nativeEnvironment(program.entry === entry); }
function context(value) {
  need(value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).every(key => ['repo','entry','input','deadlineMs'].includes(key)) &&
    value.repo === root && programs.has(value.entry) && path.isAbsolute(value.input) && !/[\0\r\n]/.test(value.input));
  directory(root); ownedBytes(value.entry); ownedBytes(__filename); ownedBytes(value.input,65536); return programs.get(value.entry);
}
function closedFrame(value, kind) { return value && typeof value === 'object' && !Array.isArray(value) && value.kind === kind; }
function groupExists(group) {
  if (group.retired) return false;
  try { process.kill(-group.id,0); return true; } catch (error) {
    // Darwin can report EPERM while an owned signing process group contains a
    // privileged helper. This is evidence of a live group, never of settlement.
    // Keep observing it; actual termination still requires native permission.
    if (error.code === 'EPERM') return true;
    if (error.code !== 'ESRCH') throw error;
    group.retired = true; return false;
  }
}
function signalGroup(group, signal) {
  if (group.retired) return;
  if (group.birth) {
    let current;
    try { current = processRecord(group.id); } catch { /* Leader can be reaped before its inherited children. */ }
    if (current && current.group === group.id && (current.start !== group.birth.start || current.parent !== group.birth.parent)) {
      group.retired = true; throw failure();
    }
  }
  try { process.kill(-group.id,signal); } catch (error) {
    if (error.code !== 'ESRCH') throw error;
    group.retired = true;
  }
}
const delay = ms => new Promise(resolve => setTimeout(resolve,ms));
async function settleGroup(group, terminate) {
  if (terminate && groupExists(group)) signalGroup(group,'SIGTERM');
  const gentle = performance.now() + 3000; while (groupExists(group) && performance.now() < gentle) await delay(50);
  if (groupExists(group)) signalGroup(group,'SIGKILL');
  const final = performance.now() + 5000; while (groupExists(group) && performance.now() < final) await delay(50);
  need(!groupExists(group));
}

// One fixed native-user Electron download pool replaces per-build UUID ZIPs.
// The parent and existing guardian retain the SAME flock open-file description;
// the package worker never receives it. The lock inode is never unlinked/replaced.
const electronCacheKind = 'aglit-factory-electron-cache-owner-v1';
const electronCacheLimit = Object.freeze({versions:4,bytes:2 * 1024 ** 3,newVersionBytes:512 * 1024 ** 2});
let workerElectronCache;
function cachePaths() {
  const home = os.userInfo().homedir; directory(home);
  return {home, base:path.join(home,'.aglit-ai','purgeable-artifacts','customer-factory-electron-cache-v1'),
    get cache() { return path.join(this.base,'electron'); }, get lock() { return path.join(this.base,'cache.lock'); },
    get owner() { return path.join(this.base,'owner.json'); }};
}
function cacheDirectory(file, create = false) {
  if (create) { try { fs.mkdirSync(file,{mode:0o700}); } catch(error) { if(error.code !== 'EEXIST') throw error; } }
  directory(file); const stat=fs.lstatSync(file,{bigint:true});
  need(stat.uid === BigInt(uid()) && !(stat.mode & 0o077n));
  return [stat.dev,stat.ino,stat.uid,stat.mode,stat.birthtimeNs].map(String).join(':');
}
function cacheFailure(reason) {
  const error = failure(); error.cacheReason = reason; return error;
}
function cacheOccurrence(pid) {
  const helper = path.join(root,'scripts/deploy/package-output-native-occurrence.py');
  need(hash(ownedBytes(helper)) === sourcePins()['scripts/deploy/package-output-native-occurrence.py']);
  let value;
  try { value=JSON.parse(native('/usr/bin/python3',['-I','-S',helper,String(pid)])); }
  catch(error) {
    try { process.kill(pid,0); } catch(absent) { if(absent.code === 'ESRCH') return null; }
    throw error;
  }
  need(value && Object.keys(value).sort().join(',') === 'pgid,pid,ppid,startMicroseconds,startSeconds,uid' &&
    value.pid === pid && value.uid === uid() && Number.isSafeInteger(value.ppid) && value.ppid > 0 &&
    Number.isSafeInteger(value.pgid) && value.pgid > 0 && /^[1-9][0-9]{0,19}$/.test(value.startSeconds) &&
    /^(?:0|[1-9][0-9]{0,5})$/.test(value.startMicroseconds) && Number(value.startMicroseconds)<1000000);
  return value;
}
function cacheSameOccurrence(a,b) { return !!a && !!b && a.pid===b.pid && a.uid===b.uid && a.startSeconds===b.startSeconds && a.startMicroseconds===b.startMicroseconds; }
function cacheBoot() {
  const value=/^\{ sec = ([1-9][0-9]*), usec = ([0-9]+) \}/.exec(native('/usr/sbin/sysctl',['-n','kern.boottime']));
  need(value && Number(value[2]) < 1000000); return value[1]+':'+value[2];
}
function cacheGroupAbsent(id) {
  try { process.kill(-id,0); return false; } catch(error) { if(error.code==='ESRCH') return true; throw error; }
}
function cacheOwner(value,lockIdentity) {
  need(value && Object.keys(value).sort().join(',')==='boot,kind,lock,owner,state,worker' && value.kind===electronCacheKind &&
    value.lock===lockIdentity && /^[1-9][0-9]*:[0-9]{1,6}$/.test(value.boot) && ['reserved','worker-held','closed'].includes(value.state));
  const occurrence = v => v && Object.keys(v).sort().join(',')==='pgid,pid,ppid,startMicroseconds,startSeconds,uid' &&
    Number.isSafeInteger(v.pid) && v.pid>1 && v.pid<=2147483647 && v.uid===uid() && Number.isSafeInteger(v.ppid) && v.ppid>0 &&
    Number.isSafeInteger(v.pgid) && v.pgid>0 && /^[1-9][0-9]{0,19}$/.test(v.startSeconds) && /^(?:0|[1-9][0-9]{0,5})$/.test(v.startMicroseconds);
  need(occurrence(value.owner) && (value.worker===null || occurrence(value.worker)) &&
    (value.state==='reserved' ? value.worker===null : value.worker && value.worker.pgid===value.worker.pid)); return value;
}
// Darwin ATTR_VOL_UUID read from the original held FD, using the qualified
// native returned-attribute bitmap ABI; no pathname-to-volume inference.
const cacheVolumeProbe = [
  'import ctypes,json,struct,uuid',
  'class Attrs(ctypes.Structure):',
  ' _fields_=[("count",ctypes.c_uint16),("reserved",ctypes.c_uint16)]+[(x,ctypes.c_uint32) for x in ("common","volume","directory","file","fork")]',
  'a=Attrs(5,0,0x80000000,0x80040000,0,0,0);b=ctypes.create_string_buffer(64)',
  'lib=ctypes.CDLL("/usr/lib/libSystem.B.dylib",use_errno=True)',
  'lib.fgetattrlist.argtypes=[ctypes.c_int,ctypes.POINTER(Attrs),ctypes.c_void_p,ctypes.c_size_t,ctypes.c_ulong]',
  'lib.fgetattrlist.restype=ctypes.c_int',
  'assert lib.fgetattrlist(3,ctypes.byref(a),b,64,0)==0',
  'assert struct.unpack_from("=I5I",b.raw)==(40,0x80000000,0x40000,0,0,0)',
  'print(json.dumps({"volume":str(uuid.UUID(bytes=b.raw[24:40])).upper()}))',
].join('\n');
function cacheVolume(fd) {
  const value=require('node:child_process').spawnSync('/usr/bin/python3',['-I','-S','-c',cacheVolumeProbe],
    {env:{PATH:'/usr/bin:/bin:/usr/sbin:/sbin'},stdio:['ignore','pipe','pipe',fd],timeout:5000,maxBuffer:65536});
  need(!value.error && value.status===0 && value.signal===null && !value.stderr.length);
  const result=JSON.parse(value.stdout);
  need(result && Object.keys(result).join(',')==='volume' && /^[A-F0-9]{8}-(?:[A-F0-9]{4}-){3}[A-F0-9]{12}$/.test(result.volume));
  return result.volume;
}
function cacheLockIdentity(fd,p) {
  const held=fs.fstatSync(fd,{bigint:true}), named=fs.lstatSync(p.lock,{bigint:true});
  const identity=s=>[s.dev,s.ino,s.uid,s.gid,s.mode,s.nlink,s.birthtimeNs].map(String).join(':');
  need(held.isFile() && named.isFile() && !named.isSymbolicLink() && held.uid===BigInt(uid()) && held.nlink===1n &&
    !(held.mode & 0o077n) && held.size===0n && identity(held)===identity(named) && fs.realpathSync(p.lock)===p.lock);
  const volume=p.volume || cacheVolume(fd);
  need(identity(fs.fstatSync(fd,{bigint:true}))===identity(held) && identity(fs.lstatSync(p.lock,{bigint:true}))===identity(held));
  // st_dev remains an immediate held/named guard, never persisted across reboot.
  return [volume,held.ino,held.uid,held.gid,held.mode,held.nlink,held.birthtimeNs].map(String).join(':');
}
function cacheOriginalClosed(value) {
  if(value.boot!==cacheBoot()) return true;
  const owner=cacheOccurrence(value.owner.pid), ownerAgain=cacheOccurrence(value.owner.pid);
  need((!owner && !ownerAgain) || owner && ownerAgain && cacheSameOccurrence(owner,ownerAgain));
  if(value.state!=='closed' && cacheSameOccurrence(value.owner,owner)) return false;
  if(!value.worker) return true;
  const worker=cacheOccurrence(value.worker.pid), workerAgain=cacheOccurrence(value.worker.pid);
  need((!worker && !workerAgain) || worker && workerAgain && cacheSameOccurrence(worker,workerAgain));
  // A missing original leader does not settle its inherited native group.
  return !cacheSameOccurrence(value.worker,worker) && cacheGroupAbsent(value.worker.pgid);
}
function cacheWriteOwner(p,value,guard) {
  guard(); let previous;
  try { previous=ownedBytes(p.owner,8192); } catch(error) { if(error.code!=='ENOENT') throw error; }
  const bytes=Buffer.from(JSON.stringify(value)+'\n'); need(bytes.length<=8192);
  const file=path.join(p.base,'.owner-'+randomUUID()+'.json');
  const fd=fs.openSync(file,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);
  try { fs.writeFileSync(fd,bytes); fs.fsyncSync(fd); guard(); need(ownedBytes(file,8192).equals(bytes));
    if(previous) need(ownedBytes(p.owner,8192).equals(previous)); else need(!fs.existsSync(p.owner));
    fs.renameSync(file,p.owner); }
  finally { fs.closeSync(fd); }
  const parent=fs.openSync(p.base,fs.constants.O_RDONLY|fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW);
  try { fs.fsyncSync(parent); guard(); need(ownedBytes(p.owner,8192).equals(bytes)); } finally { fs.closeSync(parent); }
}
function acquireElectronCache() {
  const p=cachePaths(); let fd;
  for(const folder of [path.join(p.home,'.aglit-ai'),path.join(p.home,'.aglit-ai','purgeable-artifacts')]) {
    try { fs.mkdirSync(folder,{mode:0o700}); } catch(error) { if(error.code!=='EEXIST') throw error; } directory(folder);
  }
  cacheDirectory(p.base,true); cacheDirectory(p.cache,true);
  try { fd=fs.openSync(p.lock,fs.constants.O_RDWR|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600); }
  catch(error) { if(error.code!=='EEXIST') throw error; fd=fs.openSync(p.lock,fs.constants.O_RDWR|fs.constants.O_NOFOLLOW); }
  try {
    const identity=cacheLockIdentity(fd,p), base=cacheDirectory(p.base), cache=cacheDirectory(p.cache);
    const guard=()=>{need(cacheDirectory(p.base)===base && cacheDirectory(p.cache)===cache && cacheLockIdentity(fd,p)===identity);};
    // Python exits immediately; flock stays on the retained Node descriptor.
    const code='import errno,fcntl,os,stat,sys\ns=os.fstat(3)\nassert stat.S_ISREG(s.st_mode) and s.st_uid==os.getuid() and s.st_nlink==1 and not s.st_flags and not s.st_mode&0o077\ntry: fcntl.flock(3,fcntl.LOCK_EX|fcntl.LOCK_NB)\nexcept OSError as e:\n if e.errno in (errno.EAGAIN,errno.EWOULDBLOCK): sys.exit(73)\n raise\n';
    const result=require('node:child_process').spawnSync('/usr/bin/python3',['-I','-S','-c',code+'\n'+cacheVolumeProbe],
      {env:{PATH:'/usr/bin:/bin:/usr/sbin:/sbin'},stdio:['ignore','pipe','pipe',fd],timeout:5000,maxBuffer:65536});
    if(!result.error && result.status===73) throw cacheFailure('busy');
    need(!result.error && result.status===0 && result.signal===null && !result.stderr.length);
    const observed=JSON.parse(result.stdout);
    need(observed && Object.keys(observed).join(',')==='volume' && observed.volume===identity.split(':')[0]); p.volume=observed.volume; guard();
    const names=fs.readdirSync(p.base); need(names.length<=36 && names.every(name=>['electron','cache.lock','owner.json'].includes(name) || /^\.owner-[a-f0-9-]{36}\.json$/.test(name)));
    for(const name of names.filter(name=>name.startsWith('.owner-'))) ownedBytes(path.join(p.base,name),8192);
    let prior;
    try { prior=cacheOwner(JSON.parse(ownedBytes(p.owner,8192)),identity); }
    catch(error) { if(error.code!=='ENOENT' || fs.readdirSync(p.cache).length) throw error; }
    if(prior && !cacheOriginalClosed(prior)) throw cacheFailure('previous-worker');
    const owner=cacheOccurrence(process.pid); need(owner); let value={kind:electronCacheKind,boot:cacheBoot(),lock:identity,state:'reserved',owner,worker:null};
    cacheWriteOwner(p,value,guard);
    return {fd,path:p.cache,guard,
      worker(pid) { guard(); const worker=cacheOccurrence(pid); need(worker && worker.ppid===process.pid && worker.pgid===pid); value={...value,state:'worker-held',worker}; cacheWriteOwner(p,value,guard); },
      complete() { guard(); need(value.worker && cacheGroupAbsent(value.worker.pgid)); value={...value,state:'closed'}; cacheWriteOwner(p,value,guard); },
      close() { fs.closeSync(fd); }};
  } catch(error) { if(fd!==undefined) fs.closeSync(fd); throw error; }
}
function assertWorkerElectronCache(file) {
  const p=cachePaths(); need(file===p.cache); cacheDirectory(p.base); cacheDirectory(p.cache);
  const fd=fs.openSync(p.lock,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  try { const value=cacheOwner(JSON.parse(ownedBytes(p.owner,8192)),cacheLockIdentity(fd,p)); const own=cacheOccurrence(process.pid), parent=cacheOccurrence(process.ppid);
    need(value.state==='worker-held' && value.boot===cacheBoot() && cacheSameOccurrence(value.worker,own) && cacheSameOccurrence(value.owner,parent)); }
  finally { fs.closeSync(fd); }
  return file;
}
function electronCache(version) {
  need(workerProgram?.entry===entry && /^\d+\.\d+\.\d+$/.test(version));
  const cache=assertWorkerElectronCache(workerElectronCache), keys=fs.readdirSync(cache); need(keys.length<=32);
  const requested=hash('https://github.com/electron/electron/releases/download/v'+version);
  let bytes=0,current=false;
  for(const key of keys) {
    need(/^[a-f0-9]{64}$/.test(key)); const folder=path.join(cache,key); directory(folder);
    const names=fs.readdirSync(folder); need(names.length<=1);
    // A closed interrupted vendor mkdir/rename may leave its empty key. It is
    // still counted, preserved, and the same current key can resume normally.
    if(!names.length) continue;
    const match=/^electron-v(\d+\.\d+\.\d+)-darwin-arm64\.zip$/.exec(names[0]);
    need(match && key===hash('https://github.com/electron/electron/releases/download/v'+match[1]));
    const file=path.join(folder,names[0]), stat=fs.lstatSync(file); need(stat.isFile() && !stat.isSymbolicLink() && stat.uid===uid() &&
      stat.nlink===1 && !(stat.mode&0o022) && stat.size>0 && Number.isSafeInteger(stat.size) && fs.realpathSync(file)===file);
    bytes+=stat.size; need(Number.isSafeInteger(bytes)); if(match[1]===version) current=true;
  }
  // Normal ReadWrite @electron/get validates any warm ZIP against fresh official
  // SHASUMS256 before use. ReadOnly mode would copy it and is deliberately unused.
  // This is admission, not automatic old-version retirement. A full pool gives
  // the fixed capacity diagnostic; explicit maintenance must reconcile old keys.
  if(!current && ((!keys.includes(requested) && keys.length>=electronCacheLimit.versions) || bytes+electronCacheLimit.newVersionBytes>electronCacheLimit.bytes)) throw cacheFailure('capacity');
  return cache;
}

function childCompletion(child) {
  return new Promise(resolve => { child.once('error', () => resolve({ code: null, failed: true })); child.once('close', code => resolve({ code, failed: false })); });
}
async function assertOwnedWorker(value) {
  need(process.connected && process.channel && process.send && process.argv.at(-1) === '--worker'); const program = context(value);
  const own = processRecord(process.pid); need(own.group === process.pid);
  const parent = processRecord(process.ppid); need(scriptOf(parent.pid) === program.entry && scriptOf(own.pid) === program.entry);
  need(nativeArguments(parent.pid).endsWith([program.entry,'--input',value.input,program.action || '--build',program.flag].join(' ')) ||
    nativeArguments(parent.pid).endsWith([program.relative,'--input',value.input,program.action || '--build',program.flag].join(' ')));
  admitCanonicalQueues(root);
  // The parent has already stripped every non-allowlisted alias before spawning.
  const allowed = workerEnvironment(program); need(Object.keys(process.env).every(key => Object.hasOwn(allowed,key)));
  await new Promise((resolve,reject) => {
    const timer = setTimeout(() => done(false),15000);
    const received = message => {
      try {
        const factory=program.entry===entry;
        need(closedFrame(message,'aglit-qualification-worker-start-v1') && Object.keys(message).sort().join(',') === (factory?'electronCache,kind':'kind'));
        if(factory) workerElectronCache=assertWorkerElectronCache(message.electronCache);
        done(true);
      } catch { done(false); }
    };
    const lost = () => done(false);
    const done = ok => { clearTimeout(timer); process.removeListener('message',received); process.removeListener('disconnect',lost); ok ? resolve() : reject(failure()); };
    process.once('message',received); process.once('disconnect',lost);
    process.send({ kind: 'aglit-qualification-worker-waiting-v1' }, error => { if (error) done(false); });
  });
  need(sameProcess(own,processRecord(process.pid)) && sameProcess(parent,processRecord(process.ppid))); admitCanonicalQueues(root);
  workerProgram = program;
}
async function sendWorkerResult(receipt) {
  need(process.connected && process.channel && process.send && receipt && typeof receipt === 'object' && !Array.isArray(receipt) &&
    workerProgram && receipt.kind === workerProgram.receipt && Buffer.byteLength(JSON.stringify(receipt)) <= 65536);
  await new Promise((resolve,reject) => process.send({kind:'aglit-qualification-worker-result-v1',receipt}, error => error ? reject(failure()) : resolve()));
  process.disconnect();
}
async function guardianMain(args) {
  guardianStage = 'guardian-arguments';
  need((args.length === 4 || (args.length === 5 && [portableEntry,recoveryEntry,continuationEntry].includes(args[4]))) && args[0] === '--guardian' && process.connected && process.channel && process.send);
  const program = programs.get(args.length === 5 ? args[4] : entry);
  const owner = Number(args[1]); const group = { id: Number(args[2]), retired: false }; const budget = Number(args[3]);
  need(owner === process.ppid && Number.isSafeInteger(budget) && budget >= 1000 && budget <= 2700000);
  let cacheFd;
  if(program.entry===entry) { const p=cachePaths(); cacheDirectory(p.base); cacheDirectory(p.cache); cacheLockIdentity(4,p); cacheFd=4; }
  guardianStage = 'guardian-original-child'; const original = processRecord(group.id); group.birth = original;
  need(original.parent === owner && original.group === group.id && scriptOf(group.id) === program.entry && nativeArguments(group.id).endsWith(' --worker'));
  let requested = false; const stop = () => { requested = true; };
  for (const signal of ['SIGINT','SIGTERM','SIGHUP']) process.on(signal,stop);
  process.on('disconnect',stop); process.on('message',message => { if (!closedFrame(message,'aglit-qualification-guardian-stop-v1') || Object.keys(message).length !== 1) requested = true; else requested = true; });
  guardianStage = 'guardian-ready'; await new Promise((resolve,reject) => process.send({kind:'aglit-qualification-guardian-ready-v1'}, error => error ? reject(failure()) : resolve()));
  const deadline = performance.now() + budget;
  while (groupExists(group) && !requested && process.ppid === owner && performance.now() < deadline) {
    // A live leader must remain the original child. Once reaped, its remaining
    // inherited group is still held by this guardian until it is empty.
    try { const current = processRecord(group.id);
      if (current.group === group.id && (current.start !== original.start || current.parent !== owner)) { group.retired = true; throw failure(); }
      need(current.uid === original.uid && current.group === original.group && current.start === original.start && current.parent === owner); }
    catch { if (groupExists(group)) { requested = true; break; } }
    await delay(100);
  }
  guardianStage = 'guardian-settlement'; await settleGroup(group,requested || process.ppid !== owner || performance.now() >= deadline);
  if(cacheFd!==undefined) fs.closeSync(cacheFd);
  if (process.connected) process.disconnect();
}
async function runOwnedWorker(value) {
  const program = context(value); admitCanonicalQueues(root); const budget = value.deadlineMs;
  need(Number.isSafeInteger(budget) && budget >= 1000 && budget <= 2700000);
  const env = workerEnvironment(program); let child, guardian, completed, guardianDone, group, result, rejected = false, waiting = false, ready = false;
  let electronLease;
  let outputBytes = 0; const started = performance.now(); let escalation, parentStage = 'parent-spawn';
  const acceptDiagnostic = (frame,owned,birth,source) => {
    if (!diagnosticFrame(frame) || !owned?.pid || !birth || frame.component !== (source === __filename ? 'guardian' : 'worker')) return false;
    try {
      need(sameProcess(birth,processRecord(owned.pid)) && scriptOf(owned.pid) === source);
      if(frame.stage==='qualification-electron-cache-capacity') process.stderr.write(cacheCapacityMessage);
      process.stderr.write(JSON.stringify(frame) + '\n');
      if (owned.connected) owned.send({kind:'aglit-native-build-guard-diagnostic-ack-v1'},() => {});
      abort(); return true;
    } catch { return false; }
  };
  const abort = () => {
    rejected = true;
    try { if (group && groupExists(group)) signalGroup(group,'SIGTERM'); } catch { /* Ownership failure remains rejected. */ }
    escalation ??= setTimeout(() => { try { if (group && groupExists(group)) signalGroup(group,'SIGKILL'); } catch { rejected = true; } },3000);
  };
  const timer = setTimeout(abort,budget); const signals = ['SIGINT','SIGTERM','SIGHUP']; signals.forEach(signal => process.on(signal,abort));
  try {
    if(program.entry===entry) { parentStage='qualification-electron-cache-lock'; electronLease=acquireElectronCache(); }
    parentStage='parent-spawn';
    child = spawn(process.execPath,[program.entry,'--input',value.input,program.action || '--build',program.flag,'--worker'],
      { cwd: root, env, detached: true, stdio: ['ignore','pipe','pipe','ipc'] });
    completed = childCompletion(child); child.on('error',abort);
    need(Number.isSafeInteger(child.pid) && child.pid > 1); group = { id: child.pid, retired: false };
    parentStage = 'parent-original-child'; group.birth = processRecord(group.id); need(group.birth.parent === process.pid && group.birth.group === group.id);
    if(electronLease) electronLease.worker(child.pid);
    const gate = () => { if (waiting && ready && !rejected && child.connected) {
      try { electronLease?.guard(); child.send({kind:'aglit-qualification-worker-start-v1',...(electronLease?{electronCache:electronLease.path}:{})}, error => { if (error) abort(); }); }
      catch(error) { abort(); void reportBuildFailure(error,'qualification-electron-cache-lock','parent').catch(()=>{}); }
    } };
    child.on('message',message => {
      if (closedFrame(message,'aglit-qualification-worker-waiting-v1') && Object.keys(message).length === 1 && !waiting) { waiting = true; gate(); }
      else if (closedFrame(message,'aglit-qualification-worker-result-v1') && Object.keys(message).sort().join(',') === 'kind,receipt' && !result &&
        message.receipt && message.receipt.kind === program.receipt && Buffer.byteLength(JSON.stringify(message.receipt)) <= 65536) result = message.receipt;
      else if (!acceptDiagnostic(message,child,group.birth,program.entry)) abort();
    });
    for (const stream of [child.stdout,child.stderr]) stream.on('data',bytes => { outputBytes += bytes.length; bytes.fill(0); if (outputBytes > 1048576) abort(); });
    parentStage = 'parent-guardian-spawn'; guardian = spawn(process.execPath,[__filename,'--guardian',String(process.pid),String(group.id),String(budget),...(program.entry === entry ? [] : [program.entry])],
      { cwd: root, env, detached: true, stdio: ['ignore','ignore','ignore','ipc',...(electronLease?[electronLease.fd]:[])] });
    guardianDone = childCompletion(guardian); guardian.on('error',abort);
    need(Number.isSafeInteger(guardian.pid) && guardian.pid > 1); const guardianBirth = processRecord(guardian.pid); need(guardianBirth.parent === process.pid);
    guardian.on('message',message => {
      if (closedFrame(message,'aglit-qualification-guardian-ready-v1') && Object.keys(message).length === 1 && !ready) { ready = true; gate(); }
      else if (!acceptDiagnostic(message,guardian,guardianBirth,__filename)) abort();
    });
    guardian.on('close',() => { if (groupExists(group)) abort(); });
    parentStage = 'parent-worker-settlement'; const status = await completed;
    await settleGroup(group,rejected || status.failed || status.code !== 0 || !result);
    if (guardian.connected) guardian.send({kind:'aglit-qualification-guardian-stop-v1'}, error => { if (error) rejected = true; });
    parentStage = 'parent-guardian-settlement'; const guardianStatus = await Promise.race([guardianDone,delay(10000).then(() => ({code:null,failed:true}))]);
    if (guardianStatus.failed && guardian.exitCode === null) guardian.kill('SIGTERM');
    need(!rejected && ready && waiting && status.code === 0 && !status.failed && result && guardianStatus.code === 0 && !guardianStatus.failed &&
      !groupExists(group) && performance.now() - started <= budget + 10000);
    // Cache bookkeeping cannot invalidate a fully closed signed build result.
    // A failed write preserves the previous owner record for fresh native checks.
    try { electronLease?.complete(); } catch(error) { await reportBuildFailure(error,'qualification-electron-cache-lock','parent'); }
    return result;
  } catch (error) {
    if(error?.cacheReason==='capacity') parentStage='qualification-electron-cache-capacity';
    await reportBuildFailure(error,parentStage,'parent'); throw error;
  } finally {
    clearTimeout(timer); clearTimeout(escalation); signals.forEach(signal => process.removeListener(signal,abort));
    const errors = [];
    try { if (group && groupExists(group)) await settleGroup(group,true); }
    catch (error) { errors.push(error); }
    finally {
      try {
        if (guardian && guardianDone) {
          if (guardian.exitCode === null && guardian.signalCode === null) guardian.kill('SIGTERM');
          let status = await Promise.race([guardianDone,delay(7000).then(() => undefined)]);
          if (!status) { guardian.kill('SIGKILL'); status = await Promise.race([guardianDone,delay(2000).then(() => undefined)]); }
          // A signalCode alone is not settlement: require the captured close/error
          // completion, and report cleanup failure if that completion never arrives.
          need(status && (!status.failed || !guardian.pid));
        }
      } catch (error) { errors.push(error); }
      finally { child?.stdout?.destroy(); child?.stderr?.destroy(); }
    }
    try { electronLease?.close(); } catch(error) { await reportBuildFailure(error,'qualification-electron-cache-lock','parent').catch(()=>{}); }
    if (errors.length) throw new AggregateError(errors,'Native qualification cleanup did not settle all owned processes');
  }
}
if (require.main === module) guardianMain(process.argv.slice(2)).catch(async error => { await reportBuildFailure(error,guardianStage,'guardian'); process.exitCode = 1; });
module.exports = { admitCanonicalQueues, existingKeychainEnvironment, runOwnedWorker, assertOwnedWorker, sendWorkerResult, reportBuildFailure, electronCache };
