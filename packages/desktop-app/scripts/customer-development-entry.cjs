'use strict';

// This file is physically sealed into the reusable customer development shell.
// Production app entries never load it or enable source mode from environment.
const fs = require('original-fs');
const path = require('node:path');
const os = require('node:os');
const cp = require('node:child_process');
const { createHash } = require('node:crypto');

const uid = process.getuid();
const home = os.homedir();
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const hash = /^[a-f0-9]{64}$/;
const denied = () => Error('The original Host development session is required');
const stamp = s => [s.dev, s.ino, s.uid, s.mode, s.nlink, s.size, s.mtimeMs, s.ctimeMs].join(':');
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
function directory(file) {
  const s = fs.lstatSync(file);
  if (!s.isDirectory() || s.isSymbolicLink() || s.uid !== uid || (s.mode & 0o022) || fs.realpathSync(file) !== file) throw denied();
}
function read(file, maximum = 8192) {
  if (fs.realpathSync(file) !== file) throw denied();
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const before = fs.fstatSync(fd);
    if (!before.isFile() || before.uid !== uid || before.nlink !== 1 || (before.mode & 0o077) || before.size < 1 || before.size > maximum) throw denied();
    const bytes = fs.readFileSync(fd);
    if (stamp(before) !== stamp(fs.fstatSync(fd)) || stamp(before) !== stamp(fs.lstatSync(file))) throw denied();
    return bytes;
  } finally { fs.closeSync(fd); }
}
function closed(value, keys) {
  return value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).sort().join(',') === keys.sort().join(',');
}

if (process.platform !== 'darwin' || process.type !== 'browser' || !/^VirtualMac/.test(cp.execFileSync('/usr/sbin/sysctl', ['-n', 'hw.model'], { encoding: 'utf8', timeout: 5000 }))) throw denied();
const selectors = process.argv.filter(argument => argument.startsWith('--aglit-desktop-development-session='));
if (selectors.length > 1) throw denied();
// Generation children inherit this selector from the admitted parent. It has
// no authority without this signed entry, private descriptor and original owner.
const sourceSessionId = selectors.length ? selectors[0].slice('--aglit-desktop-development-session='.length) : process.env.AGLIT_DESKTOP_DEVELOPMENT_SESSION;
if (!uuid.test(sourceSessionId)) throw denied();
const profile = path.join(home, 'Library/Application Support/Aglit Customer Guest/profile');
directory(profile);
const ownerFile = path.join(profile, 'native-local-owner.json');
const ownerBytes = read(ownerFile);
const owner = JSON.parse(ownerBytes);
const ownerKeys = ['kind', 'installationId', 'hostBinding', 'vmId', 'enrollmentRevision', 'guestUid'];
if (!closed(owner, ownerKeys) || owner.kind !== 'customer-local-guest-owner-v1' || owner.guestUid !== uid ||
    !/^aglit-[a-f0-9-]{36}$/.test(owner.vmId) || !uuid.test(owner.vmId.slice(6)) ||
    !uuid.test(owner.installationId) || !uuid.test(owner.enrollmentRevision) || !/^customer-mac:[a-f0-9]{64}$/.test(owner.hostBinding)) throw denied();
const development = path.join(home, 'Library/Application Support/Aglit Host Development');
const workspace = path.join(development, 'sources', owner.vmId, 'workspace');
directory(development); directory(workspace);
const sessionDirectory = path.join(development, 'runtime', owner.vmId, sourceSessionId);
directory(sessionDirectory);
const sessionFile = path.join(sessionDirectory, 'session.json');
const sessionBytes = read(sessionFile);
const session = JSON.parse(sessionBytes);
if (!closed(session, ['kind', 'sourceSessionId', ...ownerKeys.filter(key => key !== 'kind'), 'initialGenerationSha256']) ||
    session.kind !== 'aglit-desktop-development-session-v1' || session.sourceSessionId !== sourceSessionId || !hash.test(session.initialGenerationSha256) ||
    ownerKeys.filter(key => key !== 'kind').some(key => session[key] !== owner[key])) throw denied();
const entry = process.argv[1];
const match = typeof entry === 'string' && /^packages\/desktop-app\/dist-dev-electron\/host-builds\/([a-f0-9]{64})\/desktop-app\/electron\/(main\.js|runtime-supervisor\.js)$/.exec(path.relative(workspace, entry));
if (!match || !path.isAbsolute(entry)) throw denied();
const generationSha256 = match[1];
const generationRoot = path.resolve(path.dirname(entry), '../..');
directory(generationRoot);
const admissionBytes = read(path.join(generationRoot, 'admission.json'));
const admission = JSON.parse(admissionBytes);
if (!closed(admission, ['kind', 'sourceSessionId', ...ownerKeys.filter(key => key !== 'kind'), 'generationSha256', 'sourceCommit', 'sourceSha256']) ||
    admission.kind !== 'aglit-desktop-source-admission-v1' || admission.sourceSessionId !== sourceSessionId || admission.generationSha256 !== generationSha256 ||
    !/^[a-f0-9]{40}$/.test(admission.sourceCommit) || !hash.test(admission.sourceSha256) ||
    ownerKeys.filter(key => key !== 'kind').some(key => admission[key] !== owner[key])) throw denied();
const manifestBytes = read(path.join(generationRoot, 'generation.json'), 2 * 1024 ** 2);
const manifest = JSON.parse(manifestBytes);
if (digest(manifestBytes) !== generationSha256 ||
    !closed(manifest, ['kind', 'sourceCommit', 'sourceSha256', 'files']) || manifest.kind !== 'aglit-desktop-source-generation-manifest-v1' ||
    manifest.sourceCommit !== admission.sourceCommit || manifest.sourceSha256 !== admission.sourceSha256 ||
    !Array.isArray(manifest.files) || !manifest.files.length || manifest.files.length > 2048) throw denied();
// Only the two fixed source links created by the original Host handoff may
// cross the private guest workspace boundary. Keep receipt reads canonical.
const sharedRoot = path.join('/Volumes/My Shared Files/aglit-bootstrap/desktop-development', sourceSessionId, 'generations', generationSha256);
const mounted = cp.execFileSync('/sbin/mount', [], {encoding:'utf8', timeout:5000, maxBuffer:65536});
if (!mounted.split('\n').some(line => /^\/dev\/disk[0-9]+ on \/Volumes\/My Shared Files \(AppleVirtIOFS,/.test(line))) throw denied();
function sourceBytes(relative, maximum = 64 * 1024 ** 2) {
  if (typeof relative !== 'string' || !/^(?:desktop-app|types)\//.test(relative) || relative.split('/').some(p => !p || p === '.' || p === '..') || /[\\\r\n\0]/.test(relative)) throw denied();
  const top = relative.split('/')[0], link = path.join(generationRoot, top), target = path.join(sharedRoot, top);
  const linkStat = fs.lstatSync(link);
  if (!linkStat.isSymbolicLink() || linkStat.uid !== uid || fs.readlinkSync(link) !== target || fs.realpathSync(link) !== target) throw denied();
  const file = path.join(sharedRoot, relative);
  if (fs.realpathSync(file) !== file) throw denied();
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const before = fs.fstatSync(fd);
    if (!before.isFile() || before.nlink !== 1 || (before.mode & 0o022) || before.size < 1 || before.size > maximum) throw denied();
    const bytes = fs.readFileSync(fd);
    if (stamp(before) !== stamp(fs.fstatSync(fd)) || stamp(before) !== stamp(fs.lstatSync(file))) throw denied();
    return bytes;
  } finally { fs.closeSync(fd); }
}
for (const row of manifest.files) {
  if (!closed(row, ['path','bytes','sha256']) || !Number.isSafeInteger(row.bytes) || row.bytes < 1 || row.bytes > 64 * 1024 ** 2 || !hash.test(row.sha256)) throw denied();
  const bytes = sourceBytes(row.path);
  if (bytes.length !== row.bytes || digest(bytes) !== row.sha256) throw denied();
}
const entryBytes = sourceBytes(path.relative(generationRoot, entry));
const entryRows = manifest.files.filter(row => row.path === path.relative(generationRoot, entry));
if (entryRows.length !== 1 || !closed(entryRows[0], ['path', 'bytes', 'sha256']) ||
    entryRows[0].bytes !== entryBytes.length || entryRows[0].sha256 !== digest(entryBytes)) throw denied();
const app = path.join(workspace, 'packages/desktop-app/.cache/dev-electron-dist/Aglit AI (Dev).app');
if (process.execPath !== path.join(app, 'Contents/MacOS/Electron') || fs.realpathSync(process.execPath) !== process.execPath) throw denied();
cp.execFileSync('/usr/bin/codesign', ['--verify', '--deep', '-R', '=identifier "ai.aglit-dev.desktop" and anchor apple generic and certificate leaf[subject.OU] = "8DVJD3J343"', app], { stdio: 'ignore', timeout: 30000 });
const resources = path.join(home, 'Library/Application Support/Aglit Customer Guest/Aglit AI.app/Contents/Resources');
directory(resources);
for (const suffix of ['app.asar.unpacked/dist-electron', 'app.asar.unpacked/node_modules', 'python-venvs']) {
  if (fs.realpathSync(path.join(app, 'Contents/Resources', suffix)) !== path.join(resources, suffix)) throw denied();
}
const assertCurrent = () => {
  if (!read(ownerFile).equals(ownerBytes) || !read(sessionFile).equals(sessionBytes) ||
      !read(path.join(generationRoot, 'admission.json')).equals(admissionBytes) ||
      !read(path.join(generationRoot, 'generation.json'), 2 * 1024 ** 2).equals(manifestBytes)) throw denied();
};
Object.defineProperty(process, Symbol.for('aglit.signed-customer-development-v1'), {
  value: Object.freeze({ kind: 'aglit-signed-customer-development-v1', sourceSessionId, vmId: owner.vmId,
    guestUid: uid, workspace, sessionDirectory, generationSha256, entryPath: entry, assertCurrent }),
});
Object.assign(process.env, {
  NODE_ENV: 'development', AGLIT_RUNTIME_MODE: 'development', AGLIT_LOCAL_GUEST: '1',
  AGLIT_DESKTOP_DEVELOPMENT_SESSION: sourceSessionId,
  AGLIT_USER_DATA_PATH: profile, AGLIT_DEV_USER_DATA_PATH: profile, AGLIT_DEV_ELECTRON_USER_DATA_PATH: profile,
  AGLIT_RUNTIME_ROOT: path.join(resources, 'app.asar.unpacked'), AGLIT_AI_PATH: resources,
  AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT: resources, AGLIT_ELECTRON_DIST_DIR: generationRoot,
  AGLIT_API_SDK_USE_XPC: '0', AGLIT_DISABLE_AUTO_UPDATER: '1', AGLIT_AUTO_INSTALL_UPDATES: '0',
  NODE_PATH: path.join(resources, 'app.asar.unpacked/node_modules'),
  // Fixed loopback forwards owned by the original Host source transport.
  // These addresses never affect public/TestFlight app entries.
  AGLIT_PUBLIC_API_URL: 'http://127.0.0.1:8787', AGLIT_PUBLIC_API_BASE_URL: 'http://127.0.0.1:8787',
  VITE_DEV_SERVER_URL: 'http://127.0.0.1:5174',
});
if (match[2] === 'runtime-supervisor.js') {
  Object.assign(process.env, { SERVER_PORT: '49117', REMOTE_ACCESS_SERVER_PORT: '49118', REMOTE_CHAT_PORT: '49119', REMOTE_WEBHOOK_PORT: '49120' });
}
require('node:module').Module._initPaths();
assertCurrent();
// Compile the bytes whose digest was admitted, without reopening the path.
const Module = require('node:module').Module;
const selected = new Module(entry, module);
selected.filename = entry;
selected.paths = Module._nodeModulePaths(path.dirname(entry));
require.cache[entry] = selected;
selected._compile(entryBytes.toString('utf8'), entry);
selected.loaded = true;
