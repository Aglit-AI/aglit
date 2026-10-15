#!/usr/bin/env node
'use strict';
// Resume one independently observed accepted DMG. Never build, sign, submit,
// unlock, install, launch or publish. Existing artifacts survive any failure.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const schema = require('./customer-mac-resume.schema.json');
const entrySchema = require('./customer-host-entry.schema.json');
const manifestSchema = require('./customer-installer-manifest.schema.json');
const { validate } = require('./package-customer-mac.cjs');
const { computeBuildIdentity } = require('../../packages/desktop-app/scripts/utils/build-info-fingerprint');

const REPO = path.resolve(__dirname, '../..');
const SUBJECT = 'Developer ID Application: Aglit AI, Inc. (8DVJD3J343)';
const REQUIREMENT = '=anchor apple generic and certificate leaf[subject.OU] = "8DVJD3J343" and certificate leaf[subject.CN] = "' + SUBJECT + '"';
const ENV = Object.freeze({ PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: '/Users/admin',
  USER: 'admin', LOGNAME: 'admin', LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8', GIT_OPTIONAL_LOCKS: '0' });
let interrupted = false;
let stage = 'admission';
const holds = new Map();
const observations = new Map();
const abort = new AbortController();
let retainedWorkDirectory = null;
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
function reject() { throw new Error('customer-resume-rejected'); }
function requireValue(value) { if (!value || interrupted) reject(); }
// Duplicate keys are rejected even in receipts/native JSON. No reviver can
// recover duplicates after JSON.parse has already discarded them.
function json(bytes) {
  const text = bytes.toString('utf8'); let cursor = 0; let nodes = 0;
  const space = () => { while (/\s/.test(text[cursor] || '') && cursor < text.length) cursor++; };
  function string() {
    space(); requireValue(text[cursor] === '"'); const start = cursor++;
    while (cursor < text.length) {
      const c = text[cursor++];
      if (c === '\\') cursor++;
      else if (c === '"') return JSON.parse(text.slice(start, cursor));
    }
    reject();
  }
  function value(depth = 0) {
    space(); requireValue(depth < 32 && ++nodes < 100000);
    if (text[cursor] === '"') return string();
    if (text[cursor] === '{') {
      cursor++; space(); const out = Object.create(null);
      if (text[cursor] === '}') { cursor++; return out; }
      while (true) {
        const key = string(); requireValue(!Object.hasOwn(out, key)); space(); requireValue(text[cursor++] === ':');
        out[key] = value(depth + 1); space(); const next = text[cursor++];
        if (next === '}') return out; requireValue(next === ',');
      }
    }
    if (text[cursor] === '[') {
      cursor++; space(); const out = []; if (text[cursor] === ']') { cursor++; return out; }
      while (true) { out.push(value(depth + 1)); space(); const next = text[cursor++]; if (next === ']') return out; requireValue(next === ','); }
    }
    const match = /^(?:true|false|null|-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?)/.exec(text.slice(cursor));
    requireValue(match); cursor += match[0].length; return JSON.parse(match[0]);
  }
  const out = value(); space(); requireValue(cursor === text.length); return out;
}
function stamp(info, directory = false) {
  return [info.dev, info.ino, info.uid, info.gid, info.mode,
    ...(directory ? [] : [info.nlink, info.size, info.mtimeMs, info.ctimeMs])].join(':');
}
function admitPath(file, { directory = false, privateFile = false, nativeSystem = false, maximum = Infinity } = {}) {
  requireValue(path.resolve(file) === file && fs.realpathSync(file) === file);
  const parts = file.split('/').filter(Boolean); let current = '/';
  for (let index = 0; index <= parts.length; index++) {
    if (index) current = path.join(current, parts[index - 1]);
    const folder = index < parts.length || directory; const info = fs.lstatSync(current);
    const sticky = current === '/private/tmp' && info.uid === 0 && (info.mode & 0o1000);
    const applications = nativeSystem && current === '/Applications' && info.uid === 0 && info.gid === 80 && (info.mode & 0o7777) === 0o775;
    requireValue(!info.isSymbolicLink() && [0, process.getuid()].includes(info.uid) &&
      (!(info.mode & 0o022) || sticky || applications) &&
      (folder ? info.isDirectory() : info.isFile() && info.nlink === 1 && info.size <= maximum));
    if (index === parts.length && privateFile) requireValue(info.uid === process.getuid() && (info.mode & 0o777) === (folder ? 0o700 : 0o600));
    if (!holds.has(current)) {
      const fd = fs.openSync(current, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW |
        (folder ? fs.constants.O_DIRECTORY : fs.constants.O_NONBLOCK));
      requireValue(stamp(fs.fstatSync(fd), folder) === stamp(info, folder));
      holds.set(current, { fd, directory: folder, before: stamp(info, folder) });
    }
  }
  return holds.get(file).fd;
}
function stable() {
  requireValue(!interrupted);
  for (const [file, item] of holds) requireValue(fs.realpathSync(file) === file &&
    stamp(fs.lstatSync(file), item.directory) === item.before && stamp(fs.fstatSync(item.fd), item.directory) === item.before);
  for (const [file, before] of observations) requireValue(stamp(fs.lstatSync(file)) === before);
}
function release(file) {
  const item = holds.get(file); if (item) { fs.closeSync(item.fd); holds.delete(file); }
}
async function digestFd(fd, algorithm = 'sha256') {
  const hash = crypto.createHash(algorithm);
  for await (const bytes of fs.createReadStream('', { fd, autoClose: false, start: 0, signal: abort.signal })) { requireValue(!interrupted); hash.update(bytes); }
  return hash.digest(algorithm === 'sha512' ? 'base64' : 'hex');
}
async function command(executable, args, { milliseconds = 30000, maximum = 1024 * 1024, input, ownedCleanup = false } = {}) {
  if (!ownedCleanup) stable();
  const result = await new Promise((resolve, fail) => {
    const child = spawn(executable, args, { cwd: REPO, env: ENV, detached: false, stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
    const output = [[], []]; let size = 0; let stopped = false; let exited = false; let force; let escape;
    const finish = error => {
      clearTimeout(timer); clearTimeout(force); clearTimeout(escape); if (!ownedCleanup) abort.signal.removeEventListener('abort', stop);
      if (error) fail(new Error('native-command-rejected')); else resolve({ stdout: Buffer.concat(output[0]), stderr: Buffer.concat(output[1]) });
    };
    const stop = () => {
      if (stopped) return; stopped = true;
      if (!exited) child.kill('SIGTERM');
      force = setTimeout(() => { if (!exited) child.kill('SIGKILL'); }, 2000);
      escape = setTimeout(() => { child.stdout.destroy(); child.stderr.destroy(); child.unref(); finish(true); }, 5000);
    };
    const timer = setTimeout(stop, milliseconds); if (!ownedCleanup) abort.signal.addEventListener('abort', stop, { once: true });
    for (const [index, pipe] of [child.stdout, child.stderr].entries()) pipe.on('data', bytes => {
      size += bytes.length; if (size > maximum) stop(); else output[index].push(bytes);
    });
    child.once('exit', () => { exited = true; });
    child.once('error', () => finish(true));
    child.once('close', code => finish(stopped || code !== 0));
    if (input) { child.stdin.on('error', stop); child.stdin.end(input); }
  });
  if (!ownedCleanup) stable(); return result;
}
async function text(executable, args, options) { const result = await command(executable, args, options); return result.stdout.toString('utf8').trim(); }
async function requireQueue() {
  requireValue(process.env.AGLIT_LOW_RESOURCE_ACTIVE === '1' && process.env.AGLIT_LOW_RESOURCE_LEASE_HELD === '1');
  const ancestors = new Set(); let pid = process.ppid;
  for (let count = 0; count < 32 && pid > 1 && !ancestors.has(pid); count++) {
    ancestors.add(pid); const parent = await text('/bin/ps', ['-p', String(pid), '-o', 'ppid=']); requireValue(/^\d+$/.test(parent)); pid = Number(parent);
  }
  const owner = Number(process.env.AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID); requireValue(ancestors.has(owner));
  const heavyRoot = fs.realpathSync(process.env.AGLIT_HEAVY_DEPLOY_LOCK_ROOT || path.join(process.env.AGLIT_DEPLOY_WORK_DIR || path.join(os.userInfo().homedir, '.aglit-ai/deploy/aglit-ai'), '.deploy-locks'));
  function lease(file, leadingPid = false) {
    const before = new Set(holds.keys());
    try {
      const fd = admitPath(file, { maximum: 65536 });
      if (!leadingPid) { const value = json(fs.readFileSync(fd)); stable(); return value; }
      const bytes = Buffer.alloc(64); const count = fs.readSync(fd, bytes, 0, bytes.length, 0); stable();
      const match = /^\{\s*"pid"\s*:\s*([1-9]\d*)\s*,/.exec(bytes.subarray(0, count).toString()); requireValue(match); return Number(match[1]);
    } finally { for (const file of [...holds.keys()]) if (!before.has(file)) release(file); }
  }
  const heavyFile = path.join(heavyRoot, 'build.lease/owner.json'); const heavy = lease(heavyFile); requireValue(heavy.pid === owner && heavy.family === 'build');
  const finiteRoot = fs.realpathSync(process.env.AGLIT_LOW_RESOURCE_LOCK_ROOT || os.tmpdir()); let admitted = false;
  for (const slot of [0, 1]) {
    const file = path.join(finiteRoot, `aglit-low-resource-${process.getuid()}-${slot}.lock/owner.json`);
    if (!fs.existsSync(file)) continue;
    if (ancestors.has(lease(file, true))) admitted = true;
  }
  requireValue(admitted); stable();
}
async function signature(file, cdHash, runtime) {
  await command('/usr/bin/codesign', ['--verify', ...(runtime ? ['--deep'] : []), '--strict', '-R', REQUIREMENT, file]);
  const result = await command('/usr/bin/codesign', ['--display', '--verbose=4', file]); const display = result.stderr.toString('utf8');
  requireValue(display.split('\n').includes('Authority=' + SUBJECT) && /^TeamIdentifier=8DVJD3J343$/m.test(display) &&
    display.match(/^CDHash=([0-9a-f]{40})$/m)?.[1] === cdHash && (!runtime || /flags=.*runtime/.test(display)));
}
async function gatekeeper() { requireValue(await text('/usr/sbin/spctl', ['--status']) === 'assessments enabled'); }
async function accepted(file, type) {
  const result = await command('/usr/sbin/spctl', ['--assess', '--type', type,
    ...(type === 'open' ? ['--context', 'context:primary-signature'] : []), '--verbose=2', file]);
  const display = result.stderr.toString('utf8');
  requireValue(/: accepted$/m.test(display) && /^source=Notarized Developer ID$/m.test(display));
}
async function appProof(app, input, asar) {
  admitPath(app, { directory: true });
  const archive = path.join(app, 'Contents/Resources/app.asar'); const archiveFd = admitPath(archive, { maximum: input.appAsarSize });
  requireValue(fs.fstatSync(archiveFd).size === input.appAsarSize && await digestFd(archiveFd) === input.appAsarSha256);
  const entryFile = path.join(app, 'Contents/Resources/customer-host-entry.json'); const entryFd = admitPath(entryFile, { maximum: 16384 });
  const entry = validate(entrySchema, json(fs.readFileSync(entryFd))); requireValue(entry.sourceCommit === input.artifactSourceCommit && entry.version === input.version);
  const infoFile = path.join(app, 'Contents/Resources/app.asar.unpacked/dist-electron/desktop-app/build-info.json');
  const infoFd = admitPath(infoFile, { maximum: 2 * 1024 * 1024 }); const info = json(fs.readFileSync(infoFd));
  requireValue(info.gitCommit === input.artifactSourceCommit && info.dirty === false && info.buildId === input.appBuildId && info.fingerprint === input.appFingerprint && Array.isArray(info.files) && info.files.length === 855);
  const names = new Set();
  for (const record of info.files) {
    requireValue(record && Object.keys(record).sort().join(',') === 'bytes,path,sha256' && typeof record.path === 'string' &&
      /^(?:api|electron|standalone|bin|native)\//.test(record.path) && !record.path.includes('\\') && record.path.split('/').every(part => part && part !== '.' && part !== '..') &&
      /^[0-9a-f]{64}$/.test(record.sha256) && Number.isSafeInteger(record.bytes) && record.bytes >= 0 && record.bytes <= 512 * 1024 * 1024 && !names.has(record.path));
    names.add(record.path); const name = 'dist-electron/desktop-app/' + record.path;
    const physical = archive + '.unpacked/' + name;
    if (fs.existsSync(physical)) {
      const fd = admitPath(physical, { maximum: record.bytes });
      requireValue(fs.fstatSync(fd).size === record.bytes && await digestFd(fd) === record.sha256);
      observations.set(physical, stamp(fs.fstatSync(fd))); release(physical);
    } else {
      const entry = asar.statFile(archive, name); requireValue(!entry.link && !entry.unpacked && entry.size === record.bytes);
      const bytes = asar.extractFile(archive, name); requireValue(bytes.length === record.bytes && sha(bytes) === record.sha256);
    }
  }
  const identity = computeBuildIdentity(info); requireValue(identity.buildId === input.appBuildId && identity.fingerprint === input.appFingerprint);
  requireValue(await text('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleIdentifier', path.join(app, 'Contents/Info.plist')]) === 'ai.aglit.desktop');
  requireValue(await text('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleShortVersionString', path.join(app, 'Contents/Info.plist')]) === input.version);
  await signature(app, input.appCdHash, true); await gatekeeper();
  await command('/usr/bin/xcrun', ['stapler', 'validate', app]);
  await accepted(app, 'execute');
  stable();
}
async function treeProof(root) {
  const rows = []; let bytes = 0;
  async function visit(relative) {
    requireValue(rows.length < 100000); const file = path.join(root, relative); const info = fs.lstatSync(file);
    requireValue([0, process.getuid()].includes(info.uid) && (info.isSymbolicLink() || !(info.mode & 0o022)));
    if (info.isSymbolicLink()) {
      const target = fs.readlinkSync(file); requireValue(!path.isAbsolute(target) && path.resolve(path.dirname(file), target).startsWith(root + '/'));
      rows.push([relative, 'link', target]);
    } else if (info.isDirectory()) {
      rows.push([relative, 'directory', info.mode & 0o777]);
      for (const name of fs.readdirSync(file).sort()) await visit(path.join(relative, name));
    } else {
      requireValue(info.isFile() && info.nlink === 1 && info.size <= 1024 ** 3); const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      try { requireValue(stamp(fs.fstatSync(fd)) === stamp(info)); const digest = await digestFd(fd); requireValue(stamp(fs.lstatSync(file)) === stamp(info)); rows.push([relative, 'file', info.mode & 0o777, info.size, digest]); bytes += info.size; }
      finally { fs.closeSync(fd); }
    }
  }
  await visit(''); return { sha256: sha(Buffer.from(JSON.stringify(rows))), bytes };
}
function writeNew(directory, name, bytes) { fs.writeFileSync(path.join(directory, name), bytes, { flag: 'wx', mode: 0o600 }); }
async function finalize(inputPath) {
  requireValue(process.platform === 'darwin' && process.arch === 'arm64' && process.getuid() === 501 && os.userInfo().homedir === '/Users/admin');
  const fd = admitPath(inputPath, { privateFile: true, maximum: 16384 }); const input = validate(schema, json(fs.readFileSync(fd)));
  for (const key of ['app', 'output', 'appleLogReceipt']) requireValue(path.resolve(input[key]) === input[key]);
  await requireQueue(); requireValue(await text('/usr/sbin/sysctl', ['-n', 'hw.model']) === 'VirtualMac2,1');
  requireValue(await text('/usr/bin/git', ['--no-optional-locks', '-c', 'core.fsmonitor=false', 'rev-parse', 'HEAD']) === input.toolingSourceCommit);
  requireValue(await text('/usr/bin/git', ['--no-optional-locks', '-c', 'core.fsmonitor=false', 'status', '--porcelain', '--untracked-files=normal']) === '');
  const stem = 'Aglit.Customer-' + input.version + '-mac-arm64'; const dmg = path.join(input.output, stem + '.dmg'); const zip = path.join(input.output, stem + '.zip');
  admitPath(input.output, { directory: true }); requireValue(fs.readdirSync(input.output).join(',') === stem + '.dmg');
  let dmgFd = admitPath(dmg, { maximum: input.dmgSize }); requireValue(fs.fstatSync(dmgFd).size === input.dmgSize && await digestFd(dmgFd) === input.dmgSha256);
  const asar = require('@electron/asar'); const { buildBlockMap } = require('app-builder-lib/out/targets/blockmap/blockmap');
  requireValue(typeof asar.statFile === 'function' && typeof asar.extractFile === 'function' && typeof buildBlockMap === 'function');
  stage = 'app'; await appProof(input.app, input, asar); const originalTree = await treeProof(input.app);
  await signature(dmg, input.dmgCdHash, false); await gatekeeper();
  const space = fs.statfsSync(input.output); requireValue(space.bavail * space.bsize >= originalTree.bytes + 256 * 1024 * 1024);
  stage = 'apple-log'; const receiptFd = admitPath(input.appleLogReceipt, { privateFile: true, maximum: 16384 });
  requireValue(await digestFd(receiptFd) === input.appleLogReceiptSha256); const receipt = validate(schema.$defs.appleLogReceipt, json(fs.readFileSync(receiptFd)));
  const native = await text('/usr/bin/xcrun', ['--find', 'notarytool']);
  requireValue(native === fs.realpathSync(native) && path.basename(native) === 'notarytool' && (native.startsWith('/Applications/Xcode.app/Contents/') || native.startsWith('/Library/Developer/CommandLineTools/')));
  admitPath(native, { nativeSystem: true, maximum: 64 * 1024 * 1024 });
  await command('/usr/bin/codesign', ['--verify', '--strict', '-R', '=anchor apple', native]);
  const logBytes = (await command(native, ['log', input.submissionId, '--keychain-profile', input.notaryProfile,
    '--keychain', '/Users/admin/Library/Keychains/login.keychain-db', '--output-format', 'json', '--no-progress'], { milliseconds: 120000 })).stdout;
  const log = json(logBytes); requireValue(log.jobId === input.submissionId && log.status === 'Accepted' && log.archiveFilename === stem + '.dmg' && log.sha256 === input.dmgSha256 && sha(logBytes) === receipt.logSha256);
  requireValue(receipt.jobId === input.submissionId && receipt.sha256 === input.dmgSha256);
  await requireQueue(); requireValue(await digestFd(dmgFd) === input.dmgSha256); stable();
  stage = 'staple'; release(dmg);
  await command('/usr/bin/xcrun', ['stapler', 'staple', dmg], { milliseconds: 120000 });
  dmgFd = admitPath(dmg, { maximum: input.dmgSize + 16 * 1024 * 1024 }); await signature(dmg, input.dmgCdHash, false);
  await command('/usr/bin/xcrun', ['stapler', 'validate', dmg]); await gatekeeper();
  await accepted(dmg, 'open');
  stage = 'mounted-app'; const temporary = fs.mkdtempSync('/private/tmp/aglit-customer-resume-'); fs.chmodSync(temporary, 0o700); retainedWorkDirectory = temporary;
  admitPath(temporary, { directory: true, privateFile: true }); const temporaryStamp = stamp(fs.lstatSync(temporary), true);
  const mount = path.join(temporary, 'mount'); fs.mkdirSync(mount, { mode: 0o700 });
  const mountBefore = fs.lstatSync(mount); let mounted = false; let mountAttempted = false; let completed = false;
  const stagedZip = path.join(temporary, stem + '.zip'); const stagedBlock = stagedZip + '.blockmap';
  try {
    mountAttempted = true;
    await command('/usr/bin/hdiutil', ['attach', '-readonly', '-owners', 'on', '-nobrowse', '-noautoopen', '-mountpoint', mount, dmg], { milliseconds: 120000 }); mounted = true;
    requireValue(fs.readdirSync(mount).sort().join(',') === 'Aglit AI.app,Applications');
    const applications = path.join(mount, 'Applications'); requireValue(fs.lstatSync(applications).isSymbolicLink() && fs.readlinkSync(applications) === '/Applications');
    const inner = path.join(mount, 'Aglit AI.app'); await appProof(inner, input, asar); requireValue((await treeProof(inner)).sha256 === originalTree.sha256);
    stage = 'zip'; requireValue((await treeProof(input.app)).sha256 === originalTree.sha256); await requireQueue();
    await command('/usr/bin/ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', inner, stagedZip], { milliseconds: 600000 });
    await buildBlockMap(stagedZip, 'gzip', stagedBlock);
    const stagedZipFd = admitPath(stagedZip); const stagedBlockFd = admitPath(stagedBlock);
    const stagedZipSha = await digestFd(stagedZipFd); const stagedBlockSha = await digestFd(stagedBlockFd);
    const capacity = fs.statfsSync(input.output); requireValue(capacity.bavail * capacity.bsize >= fs.fstatSync(stagedZipFd).size + 256 * 1024 * 1024);
    requireValue(fs.readdirSync(input.output).join(',') === stem + '.dmg'); stable();
    fs.copyFileSync(stagedZip, zip, fs.constants.COPYFILE_EXCL);
    fs.copyFileSync(stagedBlock, zip + '.blockmap', fs.constants.COPYFILE_EXCL);
    stage = 'metadata'; stable();
    const manifest = validate(manifestSchema, { kind: 'aglit-customer-installer', version: input.version, platform: 'mac', arch: 'arm64',
      sourceCommit: input.artifactSourceCommit, fileName: path.basename(dmg), sha256: await digestFd(dmgFd), size: fs.fstatSync(dmgFd).size, signed: true, notarized: true });
    const zipFd = admitPath(zip); const blockFd = admitPath(zip + '.blockmap');
    requireValue(await digestFd(zipFd) === stagedZipSha && await digestFd(blockFd) === stagedBlockSha);
    const zipSha512 = await digestFd(zipFd, 'sha512');
    writeNew(input.output, 'customer-installer.json', JSON.stringify(manifest, null, 2) + '\n');
    writeNew(input.output, 'latest-mac.yml', 'version: ' + input.version + '\nfiles:\n  - url: ' + path.basename(zip) + '\n    sha512: ' + zipSha512 +
      '\n    size: ' + fs.fstatSync(zipFd).size + '\npath: ' + path.basename(zip) + '\nsha512: ' + zipSha512 + '\nreleaseDate: ' + new Date().toISOString() + '\n');
    const sums = [manifest.sha256 + '  ' + path.basename(dmg), (await digestFd(zipFd)) + '  ' + path.basename(zip), (await digestFd(blockFd)) + '  ' + path.basename(zip) + '.blockmap'];
    for (const name of ['customer-installer.json', 'latest-mac.yml']) { const fileFd = admitPath(path.join(input.output, name), { privateFile: true }); sums.push((await digestFd(fileFd)) + '  ' + name); }
    stable(); writeNew(input.output, 'SHA256SUMS', sums.join('\n') + '\n');
    requireValue(fs.readdirSync(input.output).sort().join(',') === [stem + '.dmg', stem + '.zip', stem + '.zip.blockmap', 'customer-installer.json', 'latest-mac.yml', 'SHA256SUMS'].sort().join(','));
    completed = true;
    return { status: 'customer-dmg-resumed', sourceCommit: input.artifactSourceCommit, toolingSourceCommit: input.toolingSourceCommit,
      submissionId: input.submissionId, manifest, published: false, installed: false, requiresPackagedSecurityAndPhysicalSmoke: true };
  } finally {
    // Detach only our exact private mount. No force, broad mount enumeration,
    // image deletion or cleanup of partial release files is permitted.
    if (stamp(fs.lstatSync(temporary), true) !== temporaryStamp) throw new Error('owned-mount-custody-rejected');
    if (mounted || (mountAttempted && fs.lstatSync(mount).dev !== mountBefore.dev)) {
      for (const file of [...holds.keys()]) if (file === mount || file.startsWith(mount + '/')) release(file);
      for (const file of [...observations.keys()]) if (file.startsWith(mount + '/')) observations.delete(file);
      await command('/usr/bin/hdiutil', ['detach', mount], { milliseconds: 30000, ownedCleanup: true });
    }
    fs.rmdirSync(mount);
    if (completed) {
      stable(); release(stagedZip); release(stagedBlock); fs.unlinkSync(stagedZip); fs.unlinkSync(stagedBlock);
      release(temporary); fs.rmdirSync(temporary); retainedWorkDirectory = null;
    }
  }
}
if (require.main === module) {
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { interrupted = true; abort.abort(); });
  if (process.argv.length !== 4 || process.argv[2] !== '--input') {
    console.error('customer-resume-rejected:input'); process.exitCode = 2;
  } else finalize(path.resolve(process.argv[3])).then(result => console.log(JSON.stringify(result, null, 2))).catch(() => {
    console.error(JSON.stringify({ status: 'customer-resume-rejected', stage, retainedWorkDirectory, published: false, installed: false })); process.exitCode = 2;
  }).finally(() => { for (const file of [...holds.keys()]) release(file); });
}
module.exports = { finalize };
