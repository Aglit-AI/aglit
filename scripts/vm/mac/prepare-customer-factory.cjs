#!/usr/bin/env node
'use strict';
// Fresh factory preparation only. No clone/import, guest credentials, export,
// customer activation, publishing, or image-ready receipt exists in this command.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const schema = require('./customer-factory-input.schema.json');

const REPO = path.resolve(__dirname, '../../..');
const TART_REQUIREMENT = '=identifier "com.github.cirruslabs.tart" and anchor apple generic and certificate leaf[subject.OU] = "9M2P8L4D89"';
const AGLIT_REQUIREMENT = '=anchor apple generic and certificate leaf[subject.OU] = "8DVJD3J343"';
const BLOCKERS = Object.freeze(['reviewed-first-boot-rotation-worker', 'clean-image-security-audit', 'independent-fresh-clone-rotation-proof']);
const nativeHome = () => os.userInfo().homedir;
const environment = () => ({ PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
  HOME: nativeHome(), LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8', GIT_OPTIONAL_LOCKS: '0' });
let interrupted = false;
const cancellation = new AbortController();
let child;
const held = [];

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
async function command(executable, args, env, seconds = 15) {
  stable();
  const output = await new Promise((resolve, reject) => {
    const active = spawn(executable, args, { cwd: REPO, env, stdio: ['ignore', 'pipe', 'ignore'] });
    child = active;
    let bytes = Buffer.alloc(0); let failed = false; let kill;
    const stop = () => { failed = true; active.kill('SIGTERM'); kill ??= setTimeout(() => active.kill('SIGKILL'), 2000); };
    const timer = setTimeout(stop, seconds * 1000);
    cancellation.signal.addEventListener('abort', stop, { once: true });
    active.stdout.on('data', chunk => { if (bytes.length + chunk.length > 65536) stop(); else bytes = Buffer.concat([bytes, chunk]); });
    active.once('error', () => { clearTimeout(timer); clearTimeout(kill); cancellation.signal.removeEventListener('abort', stop); if (child === active) child = undefined; reject(new Error('Factory command unavailable')); });
    active.once('close', code => { clearTimeout(timer); clearTimeout(kill); cancellation.signal.removeEventListener('abort', stop); if (child === active) child = undefined;
      code === 0 && !failed ? resolve(bytes.toString('utf8').trim()) : reject(new Error('Factory command failed')); });
  });
  stable();
  return output;
}
function pidExists(pid) { try { process.kill(pid, 0); return true; } catch { return false; } }
async function requireQueue() {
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
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
}
async function main(argv) {
  const cli = options(argv);
  const input = validate(JSON.parse(fs.readFileSync(hold(path.resolve(cli['--input']), { privateFile: true, maxBytes: 16384 }), 'utf8')));
  const plan = { kind: 'aglit-customer-mac-factory-preparation-v1', toolingSourceCommit: input.toolingSourceCommit,
    tartVersion: '2.32.1', distributionEligible: false, blockers: BLOCKERS,
    operatorPrerequisite: 'Complete macOS Setup Assistant in this fresh factory VM, using a temporary local factory account and no Apple/model/company sign-in. This is a factory-build step, never customer onboarding.' };
  if (!cli['--create']) return { ...plan, state: 'plan-only' };
  if (process.platform !== 'darwin' || process.arch !== 'arm64' || !Number.isInteger(process.getuid()) ||
      process.getuid() === 0 || Number(os.release().split('.')[0]) < 23) fail();
  const factoryRoot = path.join(nativeHome(), '.aglit-ai/builds/customer-mac-factory');
  if (path.dirname(input.outputDirectory) !== factoryRoot ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(path.basename(input.outputDirectory))) fail();
  await requireQueue();
  const env = environment();
  const model = await command('/usr/sbin/sysctl', ['-n', 'hw.model'], env);
  if (!/^(?:Mac(?:Book(?:Air|Pro)?|mini|Pro|Studio)?|iMac)\d+,\d+$/.test(model)) fail();
  const git = ['/usr/bin/git', '--no-optional-locks', '-c', 'core.fsmonitor=false'];
  if (await command(git[0], git.slice(1).concat('rev-parse', 'HEAD'), env) !== input.toolingSourceCommit ||
      await command(git[0], git.slice(1).concat('status', '--porcelain', '--untracked-files=normal'), env)) fail();
  if (fs.existsSync(input.outputDirectory)) fail();
  hold(path.dirname(input.outputDirectory), { directory: true, privateFile: true });
  const ipsw = hold(input.appleRestoreImage, { maxBytes: 32 * 1024 ** 3 });
  const verifier = hold(input.appleRestoreVerifier, { maxBytes: 64 * 1024 ** 2 });
  const tart = path.join(input.tartApplication, 'Contents/MacOS/tart');
  hold(input.tartApplication, { directory: true });
  const executable = hold(tart, { maxBytes: 64 * 1024 ** 2 });
  if (await digest(ipsw) !== input.appleRestoreSha256 || await digest(verifier) !== input.appleRestoreVerifierSha256 ||
      await digest(executable) !== input.tartExecutableSha256) fail();
  await command('/usr/bin/codesign', ['--verify', '--strict', '-R', AGLIT_REQUIREMENT, input.appleRestoreVerifier], env);
  await command('/usr/bin/codesign', ['--verify', '--deep', '--strict', '-R', TART_REQUIREMENT, input.tartApplication], env);
  await command('/usr/sbin/spctl', ['--assess', '--type', 'execute', input.tartApplication], env);
  if (!/(?:^|\s)2\.32\.1(?:\s|$)/.test(await command(tart, ['--version'], env))) fail();
  if (await command(input.appleRestoreVerifier, [input.appleRestoreImage], env, 60) !== 'supported-apple-restore') fail();
  const capacity = fs.statfsSync(path.dirname(input.outputDirectory));
  if (capacity.bavail * capacity.bsize < fs.fstatSync(ipsw).size + 64 * 1024 ** 3) fail();
  await requireQueue(); stable();
  fs.mkdirSync(input.outputDirectory, { mode: 0o700 }); hold(input.outputDirectory, { directory: true });
  const vmName = 'aglit-customer-factory-' + crypto.randomUUID();
  const tartHome = path.join(input.outputDirectory, 'tart-home'); fs.mkdirSync(tartHome, { mode: 0o700 });
  hold(tartHome, { directory: true, privateFile: true });
  const guestEnv = { ...env, TART_HOME: tartHome, TART_NO_AUTO_PRUNE: '1' };
  const staged = path.join(input.outputDirectory, 'apple-restore.ipsw');
  receipt(input.outputDirectory, { ...plan, state: 'pending', vmName,
    appleRestoreSha256: input.appleRestoreSha256, tartExecutableSha256: input.tartExecutableSha256,
    customerCloneProven: false, credentialRotationProven: false, sshHostKeyRotationProven: false }, 'factory-birth.json');
  try {
    const hash = crypto.createHash('sha256');
    const out = fs.createWriteStream(staged, { flags: 'wx', mode: 0o600 });
    const { pipeline } = require('node:stream/promises'); const { Transform } = require('node:stream');
    await pipeline(fs.createReadStream('', { fd: ipsw, autoClose: false, start: 0 }),
      new Transform({ transform(bytes, _encoding, callback) { hash.update(bytes); callback(null, bytes); } }), out, { signal: cancellation.signal });
    if (hash.digest('hex') !== input.appleRestoreSha256) fail(); stable();
    const stagedFd = hold(staged, { privateFile: true, maxBytes: 32 * 1024 ** 3 });
    if (await digest(stagedFd) !== input.appleRestoreSha256) fail();
    await command(tart, ['create', vmName, '--from-ipsw', staged], guestEnv, 1800);
    await command(tart, ['set', vmName, '--random-mac', '--random-serial'], guestEnv, 30);
    stable();
    const stagedIndex = held.findIndex(item => item.fd === stagedFd);
    fs.closeSync(held.splice(stagedIndex, 1)[0].fd);
    fs.unlinkSync(staged);
    receipt(input.outputDirectory, { ...plan, state: 'created-for-operator-setup', vmName,
      appleRestoreSha256: input.appleRestoreSha256, tartExecutableSha256: input.tartExecutableSha256,
      customerCloneProven: false, credentialRotationProven: false, sshHostKeyRotationProven: false });
    return { ...plan, state: 'created-for-operator-setup', vmName };
  } catch {
    receipt(input.outputDirectory, { ...plan, state: 'interrupted', vmName,
      customerCloneProven: false, credentialRotationProven: false, sshHostKeyRotationProven: false });
    fail(); // Preserve this exact private workspace and partial VM for its owner.
  }
}

if (require.main === module) {
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { interrupted = true; cancellation.abort(); });
  main(process.argv.slice(2)).then(value => console.log(JSON.stringify(value, null, 2))).catch(() => {
    console.error('Customer factory preparation rejected. No distribution admission was issued. Preserve any owned partial workspace.');
    process.exitCode = 2;
  }).finally(() => { for (const item of held.splice(0)) fs.closeSync(item.fd); });
}
module.exports = { main, validate, options };
