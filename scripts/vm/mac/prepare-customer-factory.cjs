#!/usr/bin/env node
'use strict';
// Fresh factory preparation only. No clone/import, guest credentials, export,
// customer activation, publishing, or image-ready receipt exists in this command.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const schema = require('./customer-factory-input-v4.schema.json');
const preparationSchema = require('./customer-factory-preparation.schema.json');
const qualification = require('./customer-factory-qualification/build-contract.cjs');
const { admitPreparationCapacity, PREPARATION_RAW_FLOOR } = require('./customer-factory-qualification/capacity.cjs');

const REPO = path.resolve(__dirname, '../../..');
const TART_REQUIREMENT = '=identifier "com.github.cirruslabs.tart" and anchor apple generic and certificate leaf[subject.OU] = "9M2P8L4D89"';
// Exact executable size in the reviewed, digest-pinned official 2.32.1 archive.
const TART_EXECUTABLE_BYTES = 72771024;
const AGLIT_REQUIREMENT = '=anchor apple generic and certificate leaf[subject.OU] = "8DVJD3J343"';
const BLOCKERS = Object.freeze(['reviewed-first-boot-rotation-worker', 'clean-image-security-audit', 'independent-fresh-clone-rotation-proof']);
const CLONE_SOURCE = 'scripts/vm/mac/clone-customer-restore.c';
const RESERVE_BYTES = 64n * 1024n ** 3n;
const nativeHome = () => os.userInfo().homedir;
const environment = () => ({ PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
  HOME: nativeHome(), LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8', GIT_OPTIONAL_LOCKS: '0' });
let interrupted = false;
const cancellation = new AbortController();
let child;
let capacity, capacityWatch, capacityFailed = false;
const held = [];
let stage = 'input', sourceCommit = 'unavailable', context, externalSignal = 'none', capacityAdmissionFailed = false;
let minimumRaw;
let freshAtRejection = { available: false, bytes: 0 }, capacityFailureKind = 'none';
let exactFailureSample = { available: false, basis: 'none', bytes: 0, requiredBytes: 0 };
const signals = new Set(['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGKILL', 'SIGABRT', 'SIGSEGV', 'SIGBUS', 'SIGILL', 'SIGTRAP', 'SIGFPE', 'SIGPIPE']);
const spawnErrors = new Set(['ENOENT', 'EACCES', 'EPERM', 'EMFILE', 'ENFILE', 'ENOMEM', 'EAGAIN']);
function emptyCommand() {
  return { stage, pid: 0, spawned: false, closeObserved: false, timedOut: false, outputLimit: false,
    ioFailure: false, cancellationRequested: false, stopReason: 'none', stdoutBytes: 0, stderrBytes: 0, stderrTruncated: false,
    exitCodeKnown: false, exitCode: -1, signal: 'none', spawnError: 'none',
    stderrDomain: 'none', stderrCodeKnown: false, stderrCode: 0 };
}
let lastCommand = emptyCommand();

function directoryOwned() {
  if (!context) return false;
  const named = fs.lstatSync(context.directory, { bigint: true });
  const open = fs.fstatSync(context.fd, { bigint: true });
  return named.isDirectory() && open.isDirectory() && !named.isSymbolicLink() &&
    named.dev === open.dev && named.ino === open.ino && named.uid === BigInt(process.getuid()) &&
    named.uid === open.uid && named.gid === open.gid && named.mode === open.mode &&
    (named.mode & 0o777n) === 0o700n && fs.realpathSync(context.directory) === context.directory;
}
function diagnosticRaw() {
  try {
    if (!directoryOwned()) return { available: false, bytes: 0 };
    const space = fs.statfsSync(context.directory, { bigint: true }), value = space.bavail * space.bsize;
    if (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER) || !directoryOwned()) return { available: false, bytes: 0 };
    return { available: true, bytes: Number(value) };
  } catch { return { available: false, bytes: 0 }; }
}
function stderrCategory(bytes, result) {
  const values = new Map();
  for (const match of bytes.toString('utf8').matchAll(/\bDomain=(VZErrorDomain|NSPOSIXErrorDomain|NSOSStatusErrorDomain|NSCocoaErrorDomain)\s+Code=(-?\d{1,10})(?:\s|$)/g)) {
    const code = Number(match[2]);
    if (Number.isSafeInteger(code) && code >= -2147483648 && code <= 2147483647) values.set(match[1] + ':' + code, [match[1], code]);
  }
  result.stderrDomain = result.stderrTruncated || values.size > 1 ? 'ambiguous' : values.size === 0 ? (result.stderrBytes ? 'unrecognized' : 'none') : [...values.values()][0][0];
  result.stderrCodeKnown = !result.stderrTruncated && values.size === 1;
  if (result.stderrCodeKnown) result.stderrCode = [...values.values()][0][1];
}
function rejectedCapacity(error) {
  capacityFailureKind = 'custody-or-query';
  const kind = error?.customerFactoryCapacityFailure, bytes = error?.observedCapacityBytes, required = error?.requiredCapacityBytes;
  if (Number.isSafeInteger(bytes) && bytes >= 0 && Number.isSafeInteger(required) && bytes < required &&
      (kind === 'raw-floor' && required === PREPARATION_RAW_FLOOR || kind === 'important-low' && required === Number(RESERVE_BYTES))) {
    capacityFailureKind = kind;
    exactFailureSample = { available: true, basis: kind === 'raw-floor' ? 'raw-free-bytes' : 'important-usage-bytes', bytes, requiredBytes: required };
    if (kind === 'raw-floor') minimumRaw = Math.min(minimumRaw ?? bytes, bytes);
  }
  // This is a distinct fresh observation, never relabelled as the exact value
  // already read at a failing capacity inequality.
  freshAtRejection = diagnosticRaw();
}
function failureDiagnostic() {
  const command = { ...lastCommand };
  const cause = command.stopReason === 'timeout' ? 'command-timeout' : command.stopReason === 'output' ? 'command-output-limit' :
    command.stopReason === 'io' ? 'command-io-failure' :
    capacityFailed || capacityAdmissionFailed ? 'capacity-' + capacityFailureKind : externalSignal !== 'none' ? 'external-interrupt' :
    command.ioFailure || command.spawnError !== 'none' ? 'command-io-failure' :
    (command.exitCodeKnown && command.exitCode !== 0 || command.signal !== 'none') ? 'native-exit' : 'custody-or-guard';
  return preparationRecord({ kind: 'aglit-customer-mac-factory-preparation-failure-v1', state: 'rejected',
    toolingSourceCommit: sourceCommit, stage, cause,
    capacityWatchRejected: capacityFailed, capacityAdmissionRejected: capacityAdmissionFailed, capacityFailureKind,
    externalSignal, abortRequested: cancellation.signal.aborted, requiredRawFloorBytes: PREPARATION_RAW_FLOOR,
    minimumObservedRaw: { available: minimumRaw !== undefined, bytes: minimumRaw ?? 0 },
    exactCapacityFailureSample: exactFailureSample, freshAtCapacityRejection: freshAtRejection,
    postStopRaw: !child && (!command.spawned || command.closeObserved) ? diagnosticRaw() : { available: false, bytes: 0 },
    command, normalBootPerformed: false, qualificationProven: false, runtimeReady: false,
    modelAccountsCopied: false, distributionEligible: false }, 'preparationFailure');
}

function fail() { throw new Error('Factory preparation guard rejected'); }
function options(argv) {
  const result = {};
  for (let index = 0; index < argv.length; index++) {
    const key = argv[index];
    if (!['--input', '--create', '--confirm-fresh-factory'].includes(key) || Object.hasOwn(result, key)) fail();
    if (key === '--input') {
      const value = argv[++index];
      if (!value || value.startsWith('--')) fail();
      result[key] = value;
    } else result[key] = true;
  }
  if (!result['--input'] || Boolean(result['--create']) !== Boolean(result['--confirm-fresh-factory'])) fail();
  return result;
}
function validate(value) {
  qualification.validate(value, schema, 0, schema);
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).length !== schema.required.length ||
      schema.required.some(key => !Object.hasOwn(value, key))) fail();
  for (const [key, rule] of Object.entries(schema.properties)) {
    if (Object.hasOwn(rule, 'const') && value[key] !== rule.const) fail();
    if (rule.type === 'string' && (typeof value[key] !== 'string' || !new RegExp(rule.pattern).test(value[key]))) fail();
  }
  for (const key of ['outputDirectory', 'appleRestoreImage', 'appleRestoreVerifier', 'tartApplication']) {
    if (path.resolve(value[key]) !== value[key]) fail();
  }
  if (value.appleRestoreVerifierSha256 !== value.restoreHelper.sha256) fail();
  return Object.freeze(value);
}
function stamp(stat) {
  return [stat.dev, stat.ino, stat.uid, stat.gid, stat.mode,
    ...(stat.isDirectory() ? [] : [stat.nlink, stat.size, stat.mtimeMs, stat.ctimeMs])].join(':');
}
function hold(file, { directory = false, privateFile = false, maxBytes = Infinity } = {}) {
  const pieces = file.split('/').filter(Boolean);
  let current = '/';
  for (const [index, piece] of ['/', ...pieces].entries()) {
    if (index) current = path.join(current, piece);
    const isDirectory = index < pieces.length || directory;
    const info = fs.lstatSync(current);
    const sticky = current === '/private/tmp' && info.uid === 0 && (info.mode & 0o1000);
    if (info.isSymbolicLink() || ![0, process.getuid()].includes(info.uid) ||
        ((info.mode & 0o022) && !sticky) || (isDirectory ? !info.isDirectory() :
          !info.isFile() || info.nlink !== 1 || info.size < 1 || info.size > maxBytes) ||
        (index === pieces.length && privateFile &&
          (info.uid !== process.getuid() || (info.mode & 0o777) !== (isDirectory ? 0o700 : 0o600)))) fail();
    const fd = fs.openSync(current, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW |
      (isDirectory ? fs.constants.O_DIRECTORY : fs.constants.O_NONBLOCK));
    held.push({ file: current, fd, before: stamp(info) });
    if (stamp(fs.fstatSync(fd)) !== stamp(info) || fs.realpathSync(current) !== current) fail();
  }
  return held[held.length - 1].fd;
}
function stable() {
  if (interrupted) fail();
  for (const item of held) {
    if (stamp(fs.lstatSync(item.file)) !== item.before || stamp(fs.fstatSync(item.fd)) !== item.before ||
        fs.realpathSync(item.file) !== item.file) fail();
  }
}
async function digest(fd) {
  const hash = crypto.createHash('sha256');
  for await (const bytes of fs.createReadStream('', { fd, autoClose: false, start: 0, signal: cancellation.signal })) {
    if (interrupted) fail();
    hash.update(bytes);
  }
  stable();
  return hash.digest('hex');
}
async function commandBytes(executable, args, env, seconds = 15, descriptors = [], input) {
  stable();
  const output = await new Promise((resolve, reject) => {
    const diagnostic = emptyCommand(); lastCommand = diagnostic;
    const captureStderr = stage === 'tart-create';
    const active = spawn(executable, args, { cwd: REPO, env,
      stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', captureStderr ? 'pipe' : 'ignore', ...descriptors] });
    child = active;
    diagnostic.spawned = Number.isInteger(active.pid) && active.pid > 0;
    diagnostic.pid = diagnostic.spawned ? active.pid : 0;
    let bytes = Buffer.alloc(0), stderr = Buffer.alloc(0); let failed = false; let kill;
    const stop = reason => {
      if (diagnostic.closeObserved) return;
      if (diagnostic.stopReason === 'none') diagnostic.stopReason = reason;
      if (reason === 'timeout') diagnostic.timedOut = true;
      if (reason === 'output') diagnostic.outputLimit = true;
      if (reason === 'io') diagnostic.ioFailure = true;
      if (reason === 'abort') diagnostic.cancellationRequested = true;
      failed = true; active.kill('SIGTERM'); kill ??= setTimeout(() => active.kill('SIGKILL'), 2000);
    };
    const abort = () => stop('abort');
    const timer = setTimeout(() => stop('timeout'), seconds * 1000);
    cancellation.signal.addEventListener('abort', abort, { once: true });
    if (cancellation.signal.aborted) abort();
    active.stdout.on('data', chunk => {
      diagnostic.stdoutBytes = Math.min(Number.MAX_SAFE_INTEGER, diagnostic.stdoutBytes + chunk.length);
      if (diagnostic.stdoutBytes > 65536) stop('output'); else bytes = Buffer.concat([bytes, chunk]);
    });
    active.stdout.on('error', () => stop('io'));
    if (captureStderr) active.stderr.on('data', chunk => {
      diagnostic.stderrBytes = Math.min(Number.MAX_SAFE_INTEGER, diagnostic.stderrBytes + chunk.length);
      if (stderr.length < 16384) stderr = Buffer.concat([stderr, chunk.subarray(0, 16384 - stderr.length)]);
      diagnostic.stderrTruncated = diagnostic.stderrBytes > 16384;
    });
    if (captureStderr) active.stderr.on('error', () => stop('io'));
    if (input !== undefined) {
      active.stdin.on('error', () => stop('io'));
      active.stdin.end(input);
    }
    // An error notification alone does not prove child/stdio closure. Keep the
    // exact owner and wait for Node's close event before recording settlement.
    active.once('error', error => { failed = true; diagnostic.spawnError = spawnErrors.has(error.code) ? error.code : 'other'; });
    active.once('close', (code, signal) => {
      diagnostic.closeObserved = true; diagnostic.exitCodeKnown = Number.isInteger(code);
      diagnostic.exitCode = diagnostic.exitCodeKnown ? code : -1;
      diagnostic.signal = signal ? (signals.has(signal) ? signal : 'other') : 'none';
      stderrCategory(stderr, diagnostic); stderr.fill(0);
      clearTimeout(timer); clearTimeout(kill); cancellation.signal.removeEventListener('abort', abort); if (child === active) child = undefined;
      code === 0 && !failed ? resolve(bytes) : reject(new Error('Factory command failed')); });
  });
  stable();
  return output;
}
async function command(executable, args, env, seconds = 15, descriptors = []) {
  return (await commandBytes(executable, args, env, seconds, descriptors)).toString('utf8').trim();
}
function requireReserve(directory) {
  stable();
  if (!capacity || capacityFailed) fail();
  try { const value = capacity.observe(); minimumRaw = Math.min(minimumRaw ?? value.observedRawBytes, value.observedRawBytes); return value; }
  catch (error) { capacityAdmissionFailed = true; rejectedCapacity(error); fail(); }
}
function admitPhysicalCapacity(custody, helper, record, directory) {
  try { return admitPreparationCapacity(custody, helper, record, directory, Number(RESERVE_BYTES)); }
  catch (error) { capacityAdmissionFailed = true; rejectedCapacity(error); fail(); }
}
function preparationRecord(value, name) {
  const contract = preparationSchema.$defs[name];
  if (!contract || !value || Object.keys(value).sort().join(',') !== [...contract.required].sort().join(',')) fail();
  qualification.validate(value, contract, 0, preparationSchema);
  return value;
}
async function compileCloneHelper(input, env) {
  stage = 'compiler-source';
  const sourceFd = hold(path.join(REPO, CLONE_SOURCE), { maxBytes: 65536 });
  const source = Buffer.alloc(fs.fstatSync(sourceFd).size);
  let at = 0;
  while (at < source.length) {
    const count = fs.readSync(sourceFd, source, at, source.length - at, at);
    if (!count) fail();
    at += count;
  }
  stable();
  const frozen = await commandBytes('/usr/bin/git', ['--no-optional-locks', '-c', 'core.fsmonitor=false',
    'cat-file', 'blob', input.toolingSourceCommit + ':' + CLONE_SOURCE], {
      ...env, GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1',
      GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
    });
  if (!source.equals(frozen)) fail();
  const directory = path.join(input.outputDirectory, 'native-preparation-' + crypto.randomUUID());
  fs.mkdirSync(directory, { mode: 0o700 });
  const directoryFd = hold(directory, { directory: true, privateFile: true });
  const helper = path.join(directory, 'clone-customer-restore');
  // Reuse the reviewed canonical native ancestry/lease admission. This local
  // build tool is never part of a distribution, signer packet or installed app.
  require('./customer-factory-qualification/build-supervision.cjs').admitCanonicalQueues(REPO);
  stage = 'compile-clone';
  const output = await commandBytes('/usr/bin/xcrun', ['--sdk', 'macosx', 'clang', '-arch', 'arm64',
    '-mmacosx-version-min=14.0', '-std=c11', '-O2', '-Wall', '-Wextra', '-Werror',
    '-x', 'c', '-', '-o', helper], { ...env, TMPDIR: directory }, 60, [], source);
  if (output.length) fail();
  stage = 'compiler-custody';
  const created = fs.lstatSync(helper);
  if (!created.isFile() || created.isSymbolicLink() || created.uid !== process.getuid() ||
      created.nlink !== 1 || created.size < 1 || created.size > 1024 ** 2 || fs.realpathSync(helper) !== helper) fail();
  fs.chmodSync(helper, 0o700);
  const helperFd = hold(helper, { maxBytes: 1024 ** 2 });
  if ((fs.fstatSync(helperFd).mode & 0o777) !== 0o700) fail();
  fs.fsyncSync(helperFd); fs.fsyncSync(directoryFd); stable();
  const helperSha256 = await digest(helperFd);
  const sourceSha256 = crypto.createHash('sha256').update(source).digest('hex');
  const compilerReceipt = preparationRecord({ kind: 'aglit-customer-mac-factory-local-compiler-v1',
    toolingSourceCommit: input.toolingSourceCommit, cloneSourceSha256: sourceSha256, cloneSourceBytes: source.length,
    cloneHelperSha256: helperSha256, cloneHelperBytes: created.size, nativeCompilerExitCode: 0,
    compilerTarget: 'arm64-apple-macos14.0', distributionEligible: false }, 'compiler');
  const compilerReceiptSha256 = receipt(directory, compilerReceipt, 'compiler.json');
  const recordFd = hold(path.join(directory, 'compiler.json'), { privateFile: true, maxBytes: 65536 });
  if (await digest(recordFd) !== compilerReceiptSha256 ||
      fs.readdirSync(directory).sort().join(',') !== 'clone-customer-restore,compiler.json') fail();
  fs.fsyncSync(directoryFd); stable();
  return { helper, sourceSha256, helperSha256, localPreparationDirectory: path.basename(directory), compilerReceiptSha256 };
}
function pidExists(pid) { try { process.kill(pid, 0); return true; } catch { return false; } }
async function requireQueue() {
  stage = 'queue';
  if (process.env.AGLIT_LOW_RESOURCE_ACTIVE !== '1' || process.env.AGLIT_LOW_RESOURCE_LEASE_HELD !== '1') fail();
  const env = environment(); const ancestors = new Set(); let pid = process.ppid;
  for (let count = 0; count < 32 && pid > 1 && !ancestors.has(pid); count++) {
    ancestors.add(pid);
    const value = await command('/bin/ps', ['-p', String(pid), '-o', 'ppid='], env);
    if (!/^\d+$/.test(value)) fail();
    pid = Number(value);
  }
  const owner = Number(process.env.AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID);
  if (!Number.isSafeInteger(owner) || !ancestors.has(owner) || !pidExists(owner)) fail();
  const readLease = (file, leadingPid = false) => {
    const begin = held.length;
    try {
      const fd = hold(file, { maxBytes: 65536 }); const bytes = Buffer.alloc(leadingPid ? 64 : 65536);
      const count = fs.readSync(fd, bytes, 0, bytes.length, 0); stable();
      if (leadingPid) { const match = /^\{\s*"pid"\s*:\s*([1-9]\d*)\s*,/.exec(bytes.subarray(0, count).toString()); if (!match) fail(); return Number(match[1]); }
      const data = JSON.parse(bytes.subarray(0, count).toString());
      return data.pid === owner && data.family === 'build';
    } finally { for (const item of held.splice(begin)) fs.closeSync(item.fd); }
  };
  const heavyRoot = fs.realpathSync(process.env.AGLIT_HEAVY_DEPLOY_LOCK_ROOT ||
    path.join(process.env.AGLIT_DEPLOY_WORK_DIR || path.join(nativeHome(), '.aglit-ai/deploy/aglit-ai'), '.deploy-locks'));
  if (!readLease(path.join(heavyRoot, 'build.lease/owner.json'))) fail();
  const finiteRoot = fs.realpathSync(process.env.AGLIT_LOW_RESOURCE_LOCK_ROOT || os.tmpdir());
  let finite = false;
  for (const slot of [0, 1]) {
    const file = path.join(finiteRoot, `aglit-low-resource-${process.getuid()}-${slot}.lock/owner.json`);
    if (fs.existsSync(file) && ancestors.has(readLease(file, true))) finite = true;
  }
  if (!finite) fail();
}
function receipt(directory, value, name = 'factory-preparation.json') {
  const file = path.join(directory, name);
  const bytes = Buffer.from(JSON.stringify(value, null, 2) + '\n');
  const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
  try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  return crypto.createHash('sha256').update(bytes).digest('hex');
}
async function prepare(argv) {
  const cli = options(argv);
  const input = validate(qualification.parse(fs.readFileSync(hold(path.resolve(cli['--input']), { privateFile: true, maxBytes: 16384 }), 'utf8')));
  sourceCommit = input.toolingSourceCommit;
  const plan = { kind: 'aglit-customer-mac-factory-preparation-v4', toolingSourceCommit: input.toolingSourceCommit,
    tartVersion: '2.32.1', distributionEligible: false, blockers: BLOCKERS,
    operatorPrerequisite: 'Install the reviewed public offline bootstrap into this pristine factory before its first boot. Do not boot, complete macOS Setup Assistant, create an account or sign in before offline admission.' };
  if (!cli['--create']) return { ...plan, state: 'plan-only' };
  stage = 'platform';
  if (process.platform !== 'darwin' || process.arch !== 'arm64' || !Number.isInteger(process.getuid()) ||
      process.getuid() === 0 || Number(os.release().split('.')[0]) < 23) fail();
  const factoryRoot = path.join(nativeHome(), '.aglit-ai/purgeable-artifacts');
  if (path.dirname(input.outputDirectory) !== factoryRoot ||
      !/^customer-mac-factory-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(path.basename(input.outputDirectory))) fail();
  await requireQueue();
  const env = environment();
  const model = await command('/usr/sbin/sysctl', ['-n', 'hw.model'], env);
  if (!/^(?:Mac(?:Book(?:Air|Pro)?|mini|Pro|Studio)?|iMac)\d+,\d+$/.test(model)) fail();
  const git = ['/usr/bin/git', '--no-optional-locks', '-c', 'core.fsmonitor=false'];
  stage = 'source';
  if (await command(git[0], git.slice(1).concat('rev-parse', 'HEAD'), env) !== input.toolingSourceCommit ||
      await command(git[0], git.slice(1).concat('status', '--porcelain', '--untracked-files=normal'), env)) fail();
  if (fs.existsSync(input.outputDirectory)) fail();
  stage = 'public-inputs';
  hold(path.dirname(input.outputDirectory), { directory: true, privateFile: true });
  const ipsw = hold(input.appleRestoreImage, { maxBytes: 32 * 1024 ** 3 });
  if (fs.fstatSync(ipsw).uid !== process.getuid()) fail();
  const verifier = hold(input.appleRestoreVerifier, { maxBytes: 64 * 1024 ** 2 });
  const tart = path.join(input.tartApplication, 'Contents/MacOS/tart');
  hold(input.tartApplication, { directory: true });
  const executable = hold(tart, { maxBytes: TART_EXECUTABLE_BYTES });
  if (fs.fstatSync(executable).size !== TART_EXECUTABLE_BYTES) fail();
  stage = 'hash-public-inputs';
  if (await digest(ipsw) !== input.appleRestoreSha256 || await digest(verifier) !== input.appleRestoreVerifierSha256 ||
      await digest(executable) !== input.tartExecutableSha256) fail();
  stage = 'verify-restore-signature';
  await command('/usr/bin/codesign', ['--verify', '--strict', '-R', AGLIT_REQUIREMENT, input.appleRestoreVerifier], env);
  stage = 'verify-tart-signature';
  await command('/usr/bin/codesign', ['--verify', '--deep', '--strict', '-R', TART_REQUIREMENT, input.tartApplication], env);
  stage = 'verify-tart-gatekeeper';
  await command('/usr/sbin/spctl', ['--assess', '--type', 'execute', input.tartApplication], env);
  stage = 'verify-tart-version';
  if (!/(?:^|\s)2\.32\.1(?:\s|$)/.test(await command(tart, ['--version'], env))) fail();
  stage = 'verify-restore-code';
  if (fs.fstatSync(verifier).size !== input.restoreHelper.bytes) fail();
  qualification.signedRestoreHelper(input.appleRestoreVerifier, input.restoreHelper); stable();
  stage = 'verify-apple-restore';
  if (await command(input.appleRestoreVerifier, [input.appleRestoreImage], env, 60) !== 'supported-apple-restore') fail();
  const capacityCustody = { directory: file => hold(file, { directory: true }),
    file: (file, maximum) => { const fd = hold(file, { maxBytes: maximum }); return { fd, size: fs.fstatSync(fd).size }; },
    hash: item => { const hash = crypto.createHash('sha256'), buffer = Buffer.alloc(1048576); let at = 0, count;
      while ((count = fs.readSync(item.fd, buffer, 0, buffer.length, at)) > 0) { at += count; hash.update(buffer.subarray(0, count)); }
      if (at !== item.size) fail(); stable(); return hash.digest('hex'); }, stable };
  stage = 'initial-capacity';
  capacity = admitPhysicalCapacity(capacityCustody, input.appleRestoreVerifier, input.restoreHelper, path.dirname(input.outputDirectory));
  // Initial admission only. Actual clone success and fresh post-clone capacity
  // below are mandatory; never assume shared blocks or allow a full-copy fallback.
  requireReserve(path.dirname(input.outputDirectory));
  await requireQueue(); stable();
  stage = 'create-namespace';
  fs.mkdirSync(input.outputDirectory, { mode: 0o700 });
  const outputFd = hold(input.outputDirectory, { directory: true, privateFile: true });
  context = { directory: input.outputDirectory, fd: outputFd };
  stage = 'namespace-capacity';
  capacity = admitPhysicalCapacity(capacityCustody, input.appleRestoreVerifier, input.restoreHelper, input.outputDirectory);
  const initialCapacity = requireReserve(input.outputDirectory);
  const vmName = 'aglit-customer-factory-' + crypto.randomUUID();
  const tartHome = path.join(input.outputDirectory, 'tart-home'); fs.mkdirSync(tartHome, { mode: 0o700 });
  hold(tartHome, { directory: true, privateFile: true });
  const guestEnv = { ...env, CI: '1', TART_HOME: tartHome, TART_NO_AUTO_PRUNE: '1' };
  const staged = path.join(input.outputDirectory, 'apple-restore.ipsw');
  try {
    // Advisory ImportantUsage is not a reservation. Failures abort only the
    // exact child attached to this invocation's cancellation signal.
    capacityWatch = setInterval(() => {
      if (cancellation.signal.aborted) return;
      try { const raw = capacity.raw(); minimumRaw = Math.min(minimumRaw ?? raw, raw); }
      catch (error) { capacityFailed = true; rejectedCapacity(error); interrupted = true; cancellation.abort(); }
    }, 2000);
    capacityWatch.unref();
    const clone = await compileCloneHelper(input, env);
    requireReserve(input.outputDirectory);
    require('./customer-factory-qualification/build-supervision.cjs').admitCanonicalQueues(REPO);
    // Source fd 3 and original private destination-directory fd 4 are the only
    // native inputs. The helper has no argv path/mode and creates one fixed name.
    stage = 'clone-restore';
    if (await command(clone.helper, [], env, 15, [ipsw, outputFd]) !== 'apfs-restore-clone-v1') fail();
    requireReserve(input.outputDirectory);
    stage = 'verify-staged-restore';
    const stagedFd = hold(staged, { privateFile: true, maxBytes: 32 * 1024 ** 3 });
    const stagedStat = fs.fstatSync(stagedFd); const sourceStat = fs.fstatSync(ipsw);
    if (stagedStat.uid !== process.getuid() || stagedStat.dev !== sourceStat.dev ||
        stagedStat.ino === sourceStat.ino || stagedStat.size !== sourceStat.size ||
        await digest(stagedFd) !== input.appleRestoreSha256) fail();
    stage = 'seal-staging';
    const restoreStaging = preparationRecord({ kind: 'aglit-customer-mac-factory-restore-staging-v4',
      toolingSourceCommit: input.toolingSourceCommit, method: 'apfs-clone-only',
      cloneSourceSha256: clone.sourceSha256, cloneHelperSha256: clone.helperSha256,
      appleRestoreSha256: input.appleRestoreSha256, bytes: stagedStat.size,
      capacity: requireReserve(input.outputDirectory), localPreparationDirectory: clone.localPreparationDirectory,
      compilerReceiptSha256: clone.compilerReceiptSha256, distributionEligible: false }, 'importantStagingV4');
    const restoreStagingSha256 = receipt(input.outputDirectory, restoreStaging, 'restore-staging.json');
    const stagingRecordFd = hold(path.join(input.outputDirectory, 'restore-staging.json'), { privateFile: true, maxBytes: 65536 });
    if (await digest(stagingRecordFd) !== restoreStagingSha256) fail();
    requireReserve(input.outputDirectory); stable();
    const provenance = { appleRestoreSha256: input.appleRestoreSha256, tartExecutableSha256: input.tartExecutableSha256, restoreStagingSha256,
      customerCloneProven: false, credentialRotationProven: false, sshHostKeyRotationProven: false };
    receipt(input.outputDirectory, { ...plan, state: 'pending', vmName, ...provenance, capacity: initialCapacity }, 'factory-birth.json');
    fs.fsyncSync(outputFd); requireReserve(input.outputDirectory);
    stage = 'tart-create';
    await command(tart, ['create', vmName, '--from-ipsw', staged], guestEnv, 1800);
    stage = 'tart-set';
    await command(tart, ['set', vmName, '--random-mac', '--random-serial'], guestEnv, 30);
    stage = 'final-capacity';
    const finalCapacity = requireReserve(input.outputDirectory);
    stage = 'finalize-restore';
    stable();
    const stagedIndex = held.findIndex(item => item.fd === stagedFd);
    fs.closeSync(held.splice(stagedIndex, 1)[0].fd);
    fs.unlinkSync(staged);
    receipt(input.outputDirectory, { ...plan, state: 'created-for-operator-setup', vmName,
      ...provenance, capacity: finalCapacity });
    return { ...plan, state: 'created-for-operator-setup', vmName, capacity: finalCapacity };
  } catch {
    receipt(input.outputDirectory, { ...plan, state: 'interrupted', vmName,
      customerCloneProven: false, credentialRotationProven: false, sshHostKeyRotationProven: false });
    fail(); // Preserve this exact private workspace and partial VM for its owner.
  } finally { clearInterval(capacityWatch); }
}

async function main(argv) {
  try { return await prepare(argv); }
  catch {
    clearInterval(capacityWatch);
    let diagnostic;
    try {
      diagnostic = failureDiagnostic();
      if (context && !child && (!lastCommand.spawned || lastCommand.closeObserved) && directoryOwned()) {
        receipt(context.directory, diagnostic, 'factory-failure.json');
        fs.fsyncSync(context.fd);
      }
    } catch { /* Failure to persist a diagnostic never admits the failed attempt. */ }
    throw Object.assign(new Error('Factory preparation guard rejected'), { factoryFailure: diagnostic });
  }
}

if (require.main === module) {
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => { externalSignal = signal; interrupted = true; cancellation.abort(); });
  main(process.argv.slice(2)).then(value => console.log(JSON.stringify(value, null, 2))).catch(error => {
    if (error.factoryFailure) console.error(JSON.stringify(error.factoryFailure));
    console.error('Customer factory preparation rejected. No distribution admission was issued. Preserve any owned partial workspace.');
    process.exitCode = 2;
  }).finally(() => { for (const item of held.splice(0)) fs.closeSync(item.fd); });
}
module.exports = { main, validate, options };
