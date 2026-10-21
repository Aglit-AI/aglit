'use strict';
// Build tooling only. No private credential, VM operation or native signer runs here.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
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
  if (component === 'parent') { process.stderr.write(JSON.stringify(frame) + '\n'); return; }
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
const sourcePins = Object.freeze({
  'scripts/deploy/with-heavy-deploy-lease.js': '57f73f6fc64b441b6d494314fa5256a59b56393bb2c694b847d5cf14a93fefc2',
  'scripts/deploy/heavy-deploy-lease-disk-admission.cjs': 'b1c7c0f3779ea091fdbd084b1c9729c845d8a0dd8b45d3f26f61a1cf40a6c3c3',
  'scripts/deploy/package-output-lifecycle.cjs': '396147bd4ca275f5b073a1f964ee0304fe47cea5345613d7bc059e76a91dc9c3',
  'scripts/deploy/package-output-native-group.cjs': '764df1cc7f175e068694a133f544eb1bb1fee2a6f23224eef9ab54dca74e8f8d',
  'scripts/deploy/package-output-native-occurrence.py': 'f081db4359a759c0dd557a40eb0f18005ffe2acc8d05fa338a8a1db8406d7ba0',
  'scripts/deploy/package-receipt-files.cjs': '9b6094eb795a8cf5a4d799f9808d1ec467e12680c81d37b4949a2c960bce5580',
  'scripts/dev/low-resource-run.js': 'b824b67d3d5ed790b84105d6937e73402d025e5ac6e560b9972401f19ffad333',
  'scripts/dev/cpu-work-capacity.js': 'b1cba33cdba39493faeeaf153e2ea673c042f56443ad6da79b7854c587dfb537',
  'scripts/dev/process-owner-watchdog.js': 'ecb97f451b61dbdaa694d2c14b8b881ab3b5e8a6b19147d6fc67c933b5295b5c',
});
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
  const before = processRecord(pid); const file = scriptOf(pid); need(path.basename(file) === path.basename(relative));
  need(hash(ownedBytes(file)) === sourcePins[relative] && hash(ownedBytes(path.join(root, relative))) === sourcePins[relative]);
  if (relative === 'scripts/deploy/with-heavy-deploy-lease.js') {
    const helper = 'scripts/deploy/heavy-deploy-lease-disk-admission.cjs';
    need(hash(ownedBytes(path.join(path.dirname(file), path.basename(helper)))) === sourcePins[helper] &&
      hash(ownedBytes(path.join(root, helper))) === sourcePins[helper]);
  }
  if (process.env.AGLIT_PACKAGE_OUTPUT_OPERATION !== undefined) {
    const deploy = relative.endsWith('low-resource-run.js') ? path.resolve(path.dirname(file),'../deploy') : path.dirname(file);
    for (const helper of ["scripts/deploy/package-output-lifecycle.cjs", "scripts/deploy/package-output-native-group.cjs", "scripts/deploy/package-output-native-occurrence.py", "scripts/deploy/package-receipt-files.cjs"]) {
      need(hash(ownedBytes(path.join(deploy,path.basename(helper)))) === sourcePins[helper] &&
        hash(ownedBytes(path.join(root,helper))) === sourcePins[helper]);
    }
  }
  const dev = path.basename(path.dirname(file)) === 'dev' ? path.dirname(file) : path.join(path.dirname(file),'../dev');
  for (const leaf of ['cpu-work-capacity.js', ...(relative.endsWith('low-resource-run.js') ? ['process-owner-watchdog.js'] : [])]) {
    const expected = 'scripts/dev/' + leaf; need(hash(ownedBytes(path.resolve(dev,leaf))) === sourcePins[expected] && hash(ownedBytes(path.join(root,expected))) === sourcePins[expected]);
  }
  need(sameProcess(before, processRecord(pid))); return before;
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
  need(finitePid); return Object.freeze({ heavyPid: heavy.pid, finitePid, finiteRoot, heavyRoot });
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
    const received = message => done(closedFrame(message,'aglit-qualification-worker-start-v1') && Object.keys(message).length === 1);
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
  if (process.connected) process.disconnect();
}
async function runOwnedWorker(value) {
  const program = context(value); admitCanonicalQueues(root); const budget = value.deadlineMs;
  need(Number.isSafeInteger(budget) && budget >= 1000 && budget <= 2700000);
  const env = workerEnvironment(program); let child, guardian, completed, guardianDone, group, result, rejected = false, waiting = false, ready = false;
  let outputBytes = 0; const started = performance.now(); let escalation, parentStage = 'parent-spawn';
  const acceptDiagnostic = (frame,owned,birth,source) => {
    if (!diagnosticFrame(frame) || !owned?.pid || !birth || frame.component !== (source === __filename ? 'guardian' : 'worker')) return false;
    try {
      need(sameProcess(birth,processRecord(owned.pid)) && scriptOf(owned.pid) === source);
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
    child = spawn(process.execPath,[program.entry,'--input',value.input,program.action || '--build',program.flag,'--worker'],
      { cwd: root, env, detached: true, stdio: ['ignore','pipe','pipe','ipc'] });
    completed = childCompletion(child); child.on('error',abort);
    need(Number.isSafeInteger(child.pid) && child.pid > 1); group = { id: child.pid, retired: false };
    parentStage = 'parent-original-child'; group.birth = processRecord(group.id); need(group.birth.parent === process.pid && group.birth.group === group.id);
    const gate = () => { if (waiting && ready && !rejected && child.connected) child.send({kind:'aglit-qualification-worker-start-v1'}, error => { if (error) abort(); }); };
    child.on('message',message => {
      if (closedFrame(message,'aglit-qualification-worker-waiting-v1') && Object.keys(message).length === 1 && !waiting) { waiting = true; gate(); }
      else if (closedFrame(message,'aglit-qualification-worker-result-v1') && Object.keys(message).sort().join(',') === 'kind,receipt' && !result &&
        message.receipt && message.receipt.kind === program.receipt && Buffer.byteLength(JSON.stringify(message.receipt)) <= 65536) result = message.receipt;
      else if (!acceptDiagnostic(message,child,group.birth,program.entry)) abort();
    });
    for (const stream of [child.stdout,child.stderr]) stream.on('data',bytes => { outputBytes += bytes.length; bytes.fill(0); if (outputBytes > 1048576) abort(); });
    parentStage = 'parent-guardian-spawn'; guardian = spawn(process.execPath,[__filename,'--guardian',String(process.pid),String(group.id),String(budget),...(program.entry === entry ? [] : [program.entry])],
      { cwd: root, env, detached: true, stdio: ['ignore','ignore','ignore','ipc'] });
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
    return result;
  } catch (error) {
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
    if (errors.length) throw new AggregateError(errors,'Native qualification cleanup did not settle all owned processes');
  }
}
if (require.main === module) guardianMain(process.argv.slice(2)).catch(async error => { await reportBuildFailure(error,guardianStage,'guardian'); process.exitCode = 1; });
module.exports = { admitCanonicalQueues, existingKeychainEnvironment, runOwnedWorker, assertOwnedWorker, sendWorkerResult, reportBuildFailure };
