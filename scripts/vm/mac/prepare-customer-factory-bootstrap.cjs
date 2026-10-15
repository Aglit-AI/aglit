#!/usr/bin/env node
'use strict';
// Public payload preparation only. Never enters a VM, signs, installs, activates,
// copies a credential, removes an account or admits a customer image.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const schema = require('./customer-factory-bootstrap.schema.json');
const REPO = path.resolve(__dirname, '../../..');
const REQUIREMENT = '=anchor apple generic and certificate leaf[subject.OU] = "8DVJD3J343" and certificate leaf[subject.CN] = "Developer ID Application: Aglit AI, Inc. (8DVJD3J343)"';
const WORKER_SOURCES = Object.freeze({
  'scripts/vm/mac/customer-guest-enrollment.swift': '8726cc27456ef753762b46f2e8b6b36fe9fc314d07c944107c02b7aad705577f',
  'scripts/vm/mac/customer-guest-enrollment-native.swift': '268aaef65943d8308b2da5f86860651cfdec3ff2bd27acc533e1d517301c08f9',
});
const AGENT_VERSION = '0.15.0';
// Derived from the actual checksum-verified official v0.15.0 Darwin archive,
// not from a source-capability claim. Only native signing-size fields vary.
const VENDOR_ARCHIVE_SHA256 = 'eb47f402f18e742a8ea96344115ca776179f9c4c67494bc0c46a10a68db280b7';
const VENDOR_BINARY_SHA256 = '8bbbffe09d207164cbabc06a2b2f5085e041290e75247d28db0a0e1fa852646e';
const VENDOR_CODE = Object.freeze({
  16777223: { subtype: 3, sha256: '7feb7eba8714a2ddbca5bd2105d839be64dae37d101eb56243e9b61987146046' },
  16777228: { subtype: 0, sha256: 'd2ef39e0947ca199c187aa38d21be30cbf83aa4c4618856e3360446ee784ba88' },
});
const held = []; let interrupted = false; let child;
function reject() { throw new Error('Factory bootstrap payload rejected'); }
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const quote = value => "'" + value.replace(/'/g, "'\\''") + "'";
const environment = () => ({ PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: os.userInfo().homedir,
  LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8', GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1' });
function stamp(info) { return [info.dev, info.ino, info.uid, info.gid, info.mode,
  ...(info.isDirectory() ? [] : [info.size, info.nlink, info.mtimeMs, info.ctimeMs])].join(':'); }
function hold(file, { directory = false, privateFile = false, maximum = 128 * 1024 ** 2 } = {}) {
  if (!path.isAbsolute(file) || path.resolve(file) !== file) reject();
  let current = '/'; const pieces = file.split('/').filter(Boolean);
  for (let index = 0; index <= pieces.length; index++) {
    if (index) current = path.join(current, pieces[index - 1]);
    const info = fs.lstatSync(current); const isDirectory = index < pieces.length || directory;
    const sticky = current === '/private/tmp' && info.uid === 0 && (info.mode & 0o1000);
    if (info.isSymbolicLink() || fs.realpathSync(current) !== current ||
        ![0, process.getuid()].includes(info.uid) || ((info.mode & 0o022) && !sticky) ||
        (isDirectory ? !info.isDirectory() : !info.isFile() || info.nlink !== 1 || info.size < 1 || info.size > maximum) ||
        (index === pieces.length && privateFile && (info.uid !== process.getuid() ||
          (info.mode & 0o777) !== (isDirectory ? 0o700 : 0o600)))) reject();
    const fd = fs.openSync(current, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW |
      (isDirectory ? fs.constants.O_DIRECTORY : fs.constants.O_NONBLOCK));
    if (stamp(fs.fstatSync(fd)) !== stamp(info)) { fs.closeSync(fd); reject(); }
    held.push({ file: current, fd, before: stamp(info) });
  }
  return held[held.length - 1].fd;
}
function stable() {
  if (interrupted) reject();
  for (const item of held) if (stamp(fs.lstatSync(item.file)) !== item.before ||
      stamp(fs.fstatSync(item.fd)) !== item.before || fs.realpathSync(item.file) !== item.file) reject();
}
function read(fd) { const info = fs.fstatSync(fd); const bytes = Buffer.alloc(info.size);
  let total = 0; while (total < bytes.length) { const count = fs.readSync(fd, bytes, total, bytes.length - total, total);
    if (!count) reject(); total += count; } stable(); return bytes; }
function stringMap(bytes) {
  const text = bytes.toString('ascii'); if (!bytes.equals(Buffer.from(text, 'ascii'))) reject();
  const result = {}; let index = 0;
  const white = () => { while (/[\t\r\n ]/.test(text[index] || '') && index < text.length) index++; };
  const token = expected => { white(); if (text[index++] !== expected) reject(); };
  const string = () => { token('"'); const begin = index;
    while (index < text.length && text[index] !== '"') {
      const code = text.charCodeAt(index++); if (code < 32 || code > 126 || code === 92 || index - begin > 4096) reject();
    }
    const value = text.slice(begin, index); if (text[index++] !== '"') reject(); return value;
  };
  token('{'); white();
  if (text[index] !== '}') while (true) {
    const key = string(); if (Object.hasOwn(result, key) || Object.keys(result).length >= 16) reject();
    token(':'); Object.defineProperty(result, key, { value: string(), enumerable: true }); white();
    if (text[index] === '}') break; token(',');
  }
  token('}'); white(); if (index !== text.length) reject(); return result;
}
function validate(value) {
  if (Object.keys(value).length !== schema.required.length || schema.required.some(key => !Object.hasOwn(value, key))) reject();
  for (const [key, rule] of Object.entries(schema.properties)) if (
      (Object.hasOwn(rule, 'const') && value[key] !== rule.const) ||
      (rule.type === 'string' && (typeof value[key] !== 'string' || !new RegExp(rule.pattern).test(value[key])))) reject();
  for (const key of ['outputDirectory', 'workerBinary', 'guestAgentBinary']) if (path.resolve(value[key]) !== value[key]) reject();
  if ((parseInt(value.factoryMac.slice(0, 2), 16) & 3) !== 2) reject();
  return Object.freeze(value);
}
function options(argv) {
  const result = {};
  for (let index = 0; index < argv.length; index++) {
    const key = argv[index]; if (!['--input', '--prepare', '--confirm-public-payload'].includes(key) || Object.hasOwn(result, key)) reject();
    if (key === '--input') { const value = argv[++index]; if (!value || value.startsWith('--')) reject(); result[key] = value; }
    else result[key] = true;
  }
  if (!result['--input'] || Boolean(result['--prepare']) !== Boolean(result['--confirm-public-payload'])) reject();
  return result;
}
async function command(executable, args, seconds = 15) {
  stable(); const output = await new Promise((resolve, fail) => {
    const current = spawn(executable, args, { cwd: REPO, env: environment(), stdio: ['ignore', 'pipe', 'pipe'] }); child = current;
    let bytes = Buffer.alloc(0); let failed = false; let kill;
    const stop = () => { failed = true; current.kill('SIGTERM'); kill ??= setTimeout(() => current.kill('SIGKILL'), 2000); };
    const timer = setTimeout(stop, seconds * 1000); const cancel = () => stop();
    const collect = chunk => { if (bytes.length + chunk.length > 65536) stop(); else bytes = Buffer.concat([bytes, chunk]); };
    current.stdout.on('data', collect); current.stderr.on('data', collect);
    current.once('error', () => { failed = true; });
    const check = setInterval(() => { if (interrupted) cancel(); }, 100); check.unref();
    current.once('close', code => { clearTimeout(timer); clearTimeout(kill); clearInterval(check);
      if (child === current) child = undefined;
      code === 0 && !failed ? resolve(bytes.toString('utf8').trim()) : fail(new Error('Factory payload command failed')); });
  }); stable(); return output;
}
async function requireQueue() {
  if (process.env.AGLIT_LOW_RESOURCE_ACTIVE !== '1' || process.env.AGLIT_LOW_RESOURCE_LEASE_HELD !== '1') reject();
  const ancestors = new Set(); let pid = process.ppid;
  for (let count = 0; count < 32 && pid > 1 && !ancestors.has(pid); count++) {
    ancestors.add(pid); const parent = await command('/bin/ps', ['-p', String(pid), '-o', 'ppid=']);
    if (!/^\d+$/.test(parent)) reject(); pid = Number(parent);
  }
  const root = fs.realpathSync(process.env.AGLIT_LOW_RESOURCE_LOCK_ROOT || os.tmpdir()); let admitted = false;
  for (const slot of [0, 1]) {
    const file = path.join(root, `aglit-low-resource-${process.getuid()}-${slot}.lock/owner.json`);
    if (!fs.existsSync(file)) continue;
    const begin = held.length;
    try {
      const fd = hold(file, { maximum: 65536 }); const one = Buffer.alloc(1); let cursor = 0;
      // The shared runner writes pid first. Consume only that field, stopping
      // at its comma; never read/decode another job's command arguments.
      const next = () => {
        if (cursor >= 64 || fs.readSync(fd, one, 0, 1, cursor++) !== 1) reject();
        return one[0];
      };
      const space = value => { while ([9, 10, 13, 32].includes(value)) value = next(); return value; };
      if (space(next()) !== 123 || space(next()) !== 34) reject();
      for (const expected of [112, 105, 100, 34]) if (next() !== expected) reject();
      if (space(next()) !== 58) reject();
      let value = space(next()); let digits = '';
      if (value < 49 || value > 57) reject();
      while (value >= 48 && value <= 57) { digits += String.fromCharCode(value); value = next(); }
      if (space(value) !== 44) reject(); stable();
      const ownerPid = Number(digits);
      if (Number.isSafeInteger(ownerPid) && ancestors.has(ownerPid)) { process.kill(ownerPid, 0); admitted = true; }
    } finally { for (const item of held.splice(begin)) fs.closeSync(item.fd); }
  }
  if (!admitted) reject();
}
function noEntitlements(native, offset, size) {
  if (offset + size > native.length || size < 12) reject();
  const blob = native.subarray(offset, offset + size);
  if (blob.readUInt32BE(0) !== 0xfade0cc0) reject();
  const length = blob.readUInt32BE(4); const count = blob.readUInt32BE(8);
  if (length > size || count > 64 || 12 + count * 8 > length) reject();
  const slots = new Set();
  for (let index = 0; index < count; index++) {
    const slot = blob.readUInt32BE(12 + index * 8); const begin = blob.readUInt32BE(16 + index * 8);
    if (slots.has(slot) || slot === 5 || slot === 7 || begin < 12 + count * 8 || begin + 8 > length) reject();
    slots.add(slot); const magic = blob.readUInt32BE(begin); const bytes = blob.readUInt32BE(begin + 4);
    if (bytes < 8 || begin + bytes > length || magic === 0xfade7171 || magic === 0xfade7172) reject();
  }
}
function workerSignature(bytes) {
  if (bytes.length < 32 || bytes.readUInt32LE(0) !== 0xfeedfacf || bytes.readUInt32LE(4) !== 0x0100000c || bytes.readUInt32LE(12) !== 2) reject();
  const count = bytes.readUInt32LE(16); const length = bytes.readUInt32LE(20);
  if (!count || count > 128 || length > 1024 * 1024 || 32 + length > bytes.length) reject();
  let cursor = 32; let found = false;
  for (let index = 0; index < count; index++) {
    if (cursor + 8 > 32 + length) reject(); const command = bytes.readUInt32LE(cursor); const size = bytes.readUInt32LE(cursor + 4);
    if (size < 8 || size % 8 || cursor + size > 32 + length) reject();
    if (command === 0x1d) {
      if (found || size !== 16) reject(); found = true;
      const offset = bytes.readUInt32LE(cursor + 8); const signatureBytes = bytes.readUInt32LE(cursor + 12);
      if (offset < 32 + length || offset + signatureBytes !== bytes.length) reject(); noEntitlements(bytes, offset, signatureBytes);
    }
    cursor += size;
  }
  if (!found || cursor !== 32 + length) reject();
}
function verifyVendorCode(bytes) {
  if (bytes.length < 48 || bytes.readUInt32BE(0) !== 0xcafebabe || bytes.readUInt32BE(4) !== 2) reject();
  const seen = new Set(); const ranges = [];
  for (let index = 0; index < 2; index++) {
    const entry = 8 + index * 20; const cpu = bytes.readUInt32BE(entry); const subtype = bytes.readUInt32BE(entry + 4);
    const offset = bytes.readUInt32BE(entry + 8); const size = bytes.readUInt32BE(entry + 12); const align = bytes.readUInt32BE(entry + 16);
    const expected = VENDOR_CODE[cpu];
    if (!expected || seen.has(cpu) || subtype !== expected.subtype || offset < 48 || size < 32 ||
        offset + size > bytes.length || align > 30 || offset % 2 ** align ||
        ranges.some(range => offset < range[1] && range[0] < offset + size)) reject();
    seen.add(cpu); ranges.push([offset, offset + size]);
    const native = Buffer.from(bytes.subarray(offset, offset + size));
    if (native.readUInt32LE(0) !== 0xfeedfacf || native.readUInt32LE(4) !== cpu || native.readUInt32LE(8) !== subtype) reject();
    const count = native.readUInt32LE(16); const length = native.readUInt32LE(20);
    if (!count || count > 128 || length > 1024 * 1024 || length + 32 > native.length) reject();
    let cursor = 32; let signatureOffset; let linkedit = false;
    for (let command = 0; command < count; command++) {
      if (cursor + 8 > 32 + length) reject();
      const type = native.readUInt32LE(cursor); const commandBytes = native.readUInt32LE(cursor + 4);
      if (commandBytes < 8 || commandBytes % 8 || cursor + commandBytes > 32 + length) reject();
      if (type === 0x1d) {
        if (signatureOffset !== undefined || commandBytes !== 16) reject();
        signatureOffset = native.readUInt32LE(cursor + 8); const signatureBytes = native.readUInt32LE(cursor + 12);
        if (signatureOffset < 32 + length || signatureOffset + signatureBytes !== native.length || signatureBytes < 12) reject();
        noEntitlements(native, signatureOffset, signatureBytes);
        // LC_CODE_SIGNATURE's offset is preserved; only the signature size can
        // change. The signature itself is independently verified by macOS.
        native.writeUInt32LE(0, cursor + 12);
      }
      if (type === 0x19 && native.subarray(cursor + 8, cursor + 24).equals(Buffer.from('__LINKEDIT\0\0\0\0\0\0'))) {
        if (linkedit || commandBytes !== 72) reject(); linkedit = true;
        native.writeBigUInt64LE(0n, cursor + 32); native.writeBigUInt64LE(0n, cursor + 48);
      }
      cursor += commandBytes;
    }
    if (cursor !== 32 + length || !linkedit || signatureOffset === undefined ||
        sha(native.subarray(0, signatureOffset)) !== expected.sha256) reject();
  }
  let end = 48;
  for (const [begin, finish] of ranges.sort((a, b) => a[0] - b[0])) {
    if (bytes.subarray(end, begin).some(byte => byte !== 0)) reject(); end = finish;
  }
  if (end !== bytes.length) reject();
}
async function verifyBinary(file, architectures) {
  await command('/usr/bin/codesign', ['--verify', '--strict', '--all-architectures', '-R', REQUIREMENT, file]);
  for (const architecture of architectures) {
    const details = await command('/usr/bin/codesign', ['--display', '--verbose=4', '--arch', architecture, file]);
    if (!/^CodeDirectory .*flags=0x[0-9a-f]+\(runtime\)/m.test(details) || !/^TeamIdentifier=8DVJD3J343$/m.test(details)) reject();
  }
}
function servicePlist() {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict>
<key>Label</key><string>ai.aglit.customer-bootstrap</string>
<key>ProgramArguments</key><array><string>/usr/local/libexec/aglit-customer/tart-guest-agent</string><string>--run-rpc</string><string>--exec-wrapper=/usr/local/libexec/aglit-customer/customer-guest-enrollment</string><string>--exec-wrapper=--rpc-gate</string></array>
<key>UserName</key><string>root</string><key>RunAtLoad</key><true/><key>KeepAlive</key><true/>
<key>WorkingDirectory</key><string>/</string><key>Umask</key><integer>63</integer>
<key>EnvironmentVariables</key><dict><key>PATH</key><string>/usr/bin:/bin:/usr/sbin:/sbin</string><key>HOME</key><string>/var/root</string><key>USER</key><string>root</string><key>LOGNAME</key><string>root</string><key>LANG</key><string>en_US.UTF-8</string><key>LC_ALL</key><string>en_US.UTF-8</string></dict>
</dict></plist>\n`;
}
const SSH_CONFIG = 'HostKey /etc/ssh/ssh_host_ed25519_key\nAllowUsers aglit\nAuthenticationMethods publickey\nPubkeyAuthentication yes\nPasswordAuthentication no\nKbdInteractiveAuthentication no\nPermitRootLogin no\nPermitUserEnvironment no\nPermitUserRC no\nAllowAgentForwarding no\nX11Forwarding no\nSubsystem sftp /usr/libexec/sftp-server\n';
function installer(input, files) {
  const checks = Object.entries(files).map(([name, digest]) => `check ${quote(name)} ${quote(digest)}`).join('\n');
  return `#!/bin/sh
# Factory operator only. Fixed public files; no credential or account operation.
set -eu
umask 077
PATH=/usr/bin:/bin:/usr/sbin:/sbin; export PATH
HOME=/var/root; USER=root; LOGNAME=root; LANG=en_US.UTF-8; LC_ALL=en_US.UTF-8
export HOME USER LOGNAME LANG LC_ALL
[ "$#" -eq 0 ] && [ "$(/usr/bin/id -u)" = 0 ]
[ "$(/usr/sbin/sysctl -n hw.model)" = VirtualMac2,1 ]
[ "$(/usr/bin/uname -m)" = arm64 ]
[ "$(/usr/sbin/networksetup -getmacaddress en0 | /usr/bin/awk '{print tolower($NF)}')" = ${quote(input.factoryMac)} ]
[ "$(/usr/sbin/ioreg -rd1 -c IOPlatformExpertDevice | /usr/bin/awk -F '\"' '/IOPlatformSerialNumber/{print $4}')" = ${quote(input.factorySerial)} ]
[ "$(/usr/bin/csrutil status)" = 'System Integrity Protection status: enabled.' ]
[ "$(/usr/bin/csrutil authenticated-root status)" = 'Authenticated Root status: enabled.' ]
[ "$(/usr/sbin/spctl --status)" = 'assessments enabled' ]
[ "$(/usr/bin/fdesetup status)" = 'FileVault is Off.' ]
[ "$(/usr/sbin/systemsetup -getremotelogin)" = 'Remote Login: On' ]
/bin/launchctl print-disabled system | /usr/bin/grep -Eq '^[[:blank:]]*"com.apple.screensharing"[[:blank:]]*=>[[:blank:]]*true[[:blank:]]*$'
if /bin/launchctl print system/com.apple.screensharing >/dev/null 2>&1; then exit 2; fi
base=$(/usr/bin/dirname "$0"); cd -P "$base"
[ "$PWD" = /private/var/tmp/aglit-customer-bootstrap-${input.factoryId} ]
checkdir() { [ -d "$1" ] && [ ! -L "$1" ] && [ "$(/usr/bin/stat -f %u "$1")" = 0 ];
  mode=$(/usr/bin/stat -f %Lp "$1");
  if [ "$1" = /private/var/tmp ]; then [ "$mode" = 1777 ]; else [ $((0$mode & 022)) -eq 0 ]; fi; }
for directory in / /private /private/var /private/var/tmp "$PWD"; do checkdir "$directory"; done
[ "$(/usr/bin/stat -f %Lp "$PWD")" = 700 ]
check() { [ -f "$1" ] && [ ! -L "$1" ] && [ "$(/usr/bin/stat -f %u "$1")" = 0 ] && [ "$(/usr/bin/stat -f %l "$1")" = 1 ];
  mode=$(/usr/bin/stat -f %Lp "$1"); [ $((0$mode & 022)) -eq 0 ];
  [ "$(/usr/bin/shasum -a 256 "$1" | /usr/bin/awk '{print $1}')" = "$2" ]; }
${checks}
check /private/etc/ssh/sshd_config ${quote(input.factorySshConfigSha256)}
for binary in customer-guest-enrollment tart-guest-agent; do /usr/bin/codesign --verify --strict -R ${quote(REQUIREMENT)} "$binary"; done
for directory in /usr /usr/local /usr/local/libexec /private/var/db /Library /Library/LaunchDaemons /private/etc /private/etc/ssh; do
  if [ -e "$directory" ] || [ -L "$directory" ]; then checkdir "$directory"; fi
done
[ ! -e /usr/local/libexec/aglit-customer ] && [ ! -L /usr/local/libexec/aglit-customer ]
[ ! -e /private/var/db/aglit-customer-factory ] && [ ! -L /private/var/db/aglit-customer-factory ]
[ ! -e /Library/LaunchDaemons/ai.aglit.customer-bootstrap.plist ] && [ ! -L /Library/LaunchDaemons/ai.aglit.customer-bootstrap.plist ]
if /bin/launchctl print system/ai.aglit.customer-bootstrap >/dev/null 2>&1; then exit 2; fi
# First mutation: create new root directories. Never adopt an existing bootstrap.
/usr/bin/install -d -o root -g wheel -m 755 /usr/local/libexec/aglit-customer
/usr/bin/install -d -o root -g wheel -m 700 /private/var/db/aglit-customer-factory
/usr/bin/install -o root -g wheel -m 755 customer-guest-enrollment tart-guest-agent /usr/local/libexec/aglit-customer/
/usr/bin/install -o root -g wheel -m 600 manifest.json /private/var/db/aglit-customer-factory/manifest.json
/usr/bin/install -o root -g wheel -m 644 ai.aglit.customer-bootstrap.plist /Library/LaunchDaemons/ai.aglit.customer-bootstrap.plist
# Save the admitted original public SSH policy once before replacing it.
/usr/bin/install -o root -g wheel -m 600 /private/etc/ssh/sshd_config /private/var/db/aglit-customer-factory/operator-sshd_config
/usr/bin/install -o root -g wheel -m 644 sshd_config /private/etc/ssh/sshd_config
check /usr/local/libexec/aglit-customer/customer-guest-enrollment ${quote(input.workerSha256)}
check /usr/local/libexec/aglit-customer/tart-guest-agent ${quote(input.guestAgentSha256)}
check /private/var/db/aglit-customer-factory/manifest.json ${quote(files['manifest.json'])}
check /Library/LaunchDaemons/ai.aglit.customer-bootstrap.plist ${quote(files['ai.aglit.customer-bootstrap.plist'])}
check /private/etc/ssh/sshd_config ${quote(files.sshd_config)}
/bin/launchctl bootstrap system /Library/LaunchDaemons/ai.aglit.customer-bootstrap.plist
printf '%s\\n' 'Factory bootstrap installed. Image admission and cold-clone validation remain incomplete.'
`;
}
async function main(argv) {
  const cli = options(argv); const input = validate(stringMap(read(hold(path.resolve(cli['--input']), { privateFile: true, maximum: 16384 }))));
  const source = {};
  for (const name of [path.relative(REPO, __filename), 'scripts/vm/mac/customer-factory-bootstrap.schema.json', ...Object.keys(WORKER_SOURCES)]) {
    source[name] = sha(read(hold(path.join(REPO, name), { maximum: 1024 * 1024 })));
    if (WORKER_SOURCES[name] && source[name] !== WORKER_SOURCES[name]) reject();
  }
  const recipe = sha(Buffer.from(JSON.stringify({ source, workerSourceCommit: input.workerSourceCommit,
    guestAgentSourceCommit: input.guestAgentSourceCommit, guestAgentVersion: AGENT_VERSION,
    vendorArchiveSha256: VENDOR_ARCHIVE_SHA256, vendorBinarySha256: VENDOR_BINARY_SHA256, vendorCode: VENDOR_CODE,
    service: servicePlist(), ssh: SSH_CONFIG })));
  const result = { kind: 'aglit-customer-mac-factory-bootstrap-payload-v1', state: 'plan-only',
    toolingSourceCommit: input.toolingSourceCommit, factoryId: input.factoryId, factoryRecipeSha256: recipe,
    workerSourceCommit: input.workerSourceCommit, workerSha256: input.workerSha256,
    guestAgentSourceCommit: input.guestAgentSourceCommit, guestAgentSha256: input.guestAgentSha256,
    files: {}, installed: false, activated: false, coldCloneProven: false, postLoginVolumeOwnershipVerified: false,
    runtimeReady: false, modelAccountsCopied: false, distributionEligible: false };
  if (!cli['--prepare']) return result;
  if (process.platform !== 'darwin' || process.arch !== 'arm64' || !Number.isInteger(process.getuid()) ||
      process.getuid() === 0 || Number(os.release().split('.')[0]) < 23) reject();
  const root = path.join(os.userInfo().homedir, '.aglit-ai/builds/customer-mac-bootstrap');
  if (path.dirname(input.outputDirectory) !== root || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(path.basename(input.outputDirectory))) reject();
  await requireQueue();
  const git = ['--no-optional-locks', '-c', 'core.fsmonitor=false'];
  if (await command('/usr/bin/git', [...git, 'rev-parse', 'HEAD']) !== input.toolingSourceCommit ||
      await command('/usr/bin/git', [...git, 'status', '--porcelain', '--untracked-files=normal'])) reject();
  if (fs.existsSync(input.outputDirectory)) reject(); hold(root, { directory: true, privateFile: true });
  const binaries = {};
  for (const [file, digest] of [[input.workerBinary, input.workerSha256], [input.guestAgentBinary, input.guestAgentSha256]]) {
    const bytes = read(hold(file)); if (sha(bytes) !== digest) reject();
    if (file === input.guestAgentBinary) { verifyVendorCode(bytes); await verifyBinary(file, ['arm64', 'x86_64']); }
    else {
      workerSignature(bytes);
      await verifyBinary(file, ['arm64']);
    }
    binaries[path.basename(file)] = bytes;
  }
  stable(); await requireQueue();
  const manifest = { kind: 'aglit-customer-mac-factory-enrollment-v1', factoryId: input.factoryId,
    factoryMac: input.factoryMac, factorySerial: input.factorySerial, workerSourceCommit: input.workerSourceCommit,
    workerSha256: input.workerSha256, guestAgentSourceCommit: input.guestAgentSourceCommit,
    guestAgentSha256: input.guestAgentSha256, servicePlistSha256: sha(servicePlist()), sshConfigSha256: sha(SSH_CONFIG), factoryRecipeSha256: recipe };
  const files = { ...binaries, 'ai.aglit.customer-bootstrap.plist': Buffer.from(servicePlist()),
    sshd_config: Buffer.from(SSH_CONFIG), 'manifest.json': Buffer.from(JSON.stringify(manifest, null, 2) + '\n') };
  for (const [name, bytes] of Object.entries(files)) result.files[name] = sha(bytes);
  files['install-public-bootstrap.sh'] = Buffer.from(installer(input, result.files));
  result.files['install-public-bootstrap.sh'] = sha(files['install-public-bootstrap.sh']);
  // No files are emitted until every schema/source/binary/queue check passes.
  stable(); fs.mkdirSync(input.outputDirectory, { mode: 0o700 });
  for (const [name, bytes] of Object.entries(files)) {
    const file = path.join(input.outputDirectory, name);
    fs.writeFileSync(file, bytes, { flag: 'wx', mode: name.endsWith('.sh') || name in binaries ? 0o500 : 0o400 });
    if (sha(read(hold(file))) !== result.files[name]) reject();
  }
  stable(); result.state = 'prepared-for-factory-operator';
  fs.writeFileSync(path.join(input.outputDirectory, 'payload-preparation.json'), JSON.stringify(result, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  return result;
}
if (require.main === module) {
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { interrupted = true; child?.kill('SIGTERM'); });
  main(process.argv.slice(2)).then(value => console.log(JSON.stringify(value, null, 2))).catch(() => {
    console.error('Factory bootstrap payload rejected. Preserve any owned partial output; no image was admitted.'); process.exitCode = 2;
  }).finally(() => { for (const item of held.splice(0)) fs.closeSync(item.fd); });
}
module.exports = { main, options, validate, stringMap, installer, servicePlist, verifyVendorCode };
