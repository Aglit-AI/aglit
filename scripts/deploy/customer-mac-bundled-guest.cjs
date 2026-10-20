'use strict';
// Build-only admission of the exact public runtime ZIP. Never extracts, launches,
// signs, changes release trust, or substitutes the Host as guest software.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const schema = require('./customer-guest-archive.schema.json');
const { computeBuildIdentity } = require('../../packages/desktop-app/scripts/utils/build-info-fingerprint');
const resource = 'customer-guest-runtime.zip';
const maximum = 2 * 1024 ** 3;
const rejected = () => new Error('Exact reviewed public Mac guest runtime archive required');
const need = value => { if (!value) throw rejected(); };
const stamp = s => [s.dev, s.ino, s.uid, s.gid, s.mode, s.nlink, s.size, s.mtimeNs, s.ctimeNs].join(':');
function baseline(value) {
  need(value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).sort().join(',') === schema.required.slice().sort().join(','));
  for (const [name, rule] of Object.entries(schema.properties)) {
    const item = value[name];
    if (Object.hasOwn(rule, 'const')) need(item === rule.const);
    if (rule.type === 'string') need(typeof item === 'string' && (!rule.pattern || new RegExp(rule.pattern).test(item)));
    if (rule.type === 'integer') need(Number.isSafeInteger(item) && item >= rule.minimum && item <= rule.maximum);
  }
  need(value.bytes <= maximum);
  return value;
}
function archive(file, value) {
  need(typeof file === 'string' && path.isAbsolute(file) && path.resolve(file) === file && !/[\x00-\x1f\x7f]/.test(file));
  const before = fs.lstatSync(file, { bigint: true });
  need(before.isFile() && !before.isSymbolicLink() && [0n, BigInt(process.getuid())].includes(before.uid) && !(before.mode & 0o022n) &&
    before.nlink === 1n && before.size === BigInt(value.bytes) && fs.realpathSync(file) === file);
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const stable = () => need(stamp(fs.fstatSync(fd, { bigint: true })) === stamp(before) &&
      stamp(fs.lstatSync(file, { bigint: true })) === stamp(before) && fs.realpathSync(file) === file);
    const verify = () => {
      stable(); const hash = createHash('sha256'), buffer = Buffer.alloc(1024 * 1024); let size = 0;
      for (;;) { const count = fs.readSync(fd, buffer, 0, buffer.length, size); if (!count) break; size += count; need(size <= value.bytes); hash.update(buffer.subarray(0, count)); }
      need(size === value.bytes && hash.digest('hex') === value.sha256); stable();
    };
    verify(); return { stable, verify, close: () => fs.closeSync(fd) };
  } catch (error) { fs.closeSync(fd); throw error; }
}
function assertHostTreeBudget(bundle) {
  need(path.isAbsolute(bundle) && fs.realpathSync(bundle) === bundle);
  let bytes = 0n, entries = 0;
  const visit = file => {
    need(++entries <= 8192); const st = fs.lstatSync(file, { bigint: true });
    if (st.isSymbolicLink()) { const target = fs.realpathSync(file); need(target.startsWith(bundle + path.sep)); }
    else if (st.isDirectory()) for (const leaf of fs.readdirSync(file)) visit(path.join(file, leaf));
    else { need(st.isFile() && st.nlink === 1n); bytes += st.size; need(bytes <= BigInt(maximum)); }
  };
  visit(bundle); return { bytes: Number(bytes), entries };
}
function hasBundledGuest(resources) {
  try { fs.lstatSync(path.join(resources, resource)); return true; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}
function admitCustomerMacBundledGuest(file, descriptor) {
  const value = baseline(descriptor), held = archive(file, value);
  try {
    const env = { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LANG: 'C', LC_ALL: 'C', PYTHONDONTWRITEBYTECODE: '1', GIT_NO_REPLACE_OBJECTS: '1' };
    const marker = 'Aglit AI.app/Contents/Resources/app.asar.unpacked/dist-electron/desktop-app/build-info.json';
    const script = 'import json,plistlib,sys,zipfile\nwith zipfile.ZipFile(sys.argv[1]) as z:\n i=z.getinfo(sys.argv[2]);p=z.getinfo("Aglit AI.app/Contents/Info.plist");assert 0<i.file_size<=1048576 and 0<p.file_size<=1048576\n info=json.loads(z.read(i));plist=plistlib.loads(z.read(p));print(json.dumps({"info":info,"bundleId":plist.get("CFBundleIdentifier"),"version":plist.get("CFBundleShortVersionString")}))';
    const metadata = JSON.parse(execFileSync('/usr/bin/python3', ['-I', '-S', '-c', script, file, marker],
      { env, stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000, maxBuffer: 2 * 1024 ** 2 }));
    const info = metadata.info;
    need(metadata.bundleId === value.bundleId && metadata.version === value.version && info && info.gitCommit === value.sourceCommit &&
      info.version === value.version && info.dirty === false && !Object.hasOwn(info, 'runtimeReleaseFeedUrl') &&
      info.fingerprint === value.baselineFingerprint && computeBuildIdentity(info).fingerprint === value.baselineFingerprint && info.buildId === value.baselineFingerprint.slice(0, 12));
    const privacy = JSON.parse(execFileSync('/usr/bin/python3', [path.join(__dirname, 'scan-public-native-guest.py'), file, 'mac', value.sourceCommit],
      { env, stdio: ['ignore', 'pipe', 'pipe'], timeout: 1800000, maxBuffer: 65536 }));
    need(privacy && Object.keys(privacy).sort().join(',') === 'archiveBytes,archiveSha256,kind,platform,sourceCommit' &&
      privacy.kind === 'aglit-public-native-guest-privacy-v1' && privacy.platform === 'mac' && privacy.sourceCommit === value.sourceCommit &&
      privacy.archiveBytes === value.bytes && privacy.archiveSha256 === value.sha256);
    held.verify();
    return Object.freeze({ resource, file, verify: held.verify, close: held.close,
      verifyCopied(target) { const copy = archive(target, value); try { copy.verify(); } finally { copy.close(); } } });
  } catch { held.close(); throw rejected(); }
}
module.exports = { admitCustomerMacBundledGuest, assertHostTreeBudget, hasBundledGuest, resource };
