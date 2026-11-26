"use strict";
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {createHash, randomUUID} = require('node:crypto');

// One native OS installation per account-server environment. VM guests have
// their own OS storage; mobile and Host VM employee selection do not use this.
function nativeIdentityRecord(profile, origin) {
  const server = new URL(origin);
  origin = ['aglit.app','console.aglit.app','dev.aglit.ai'].includes(server.hostname)
    ? 'https://dev.aglit.ai' : server.origin;
  const base = process.platform === 'darwin' ? path.join(os.homedir(), 'Library/Application Support') :
    process.platform === 'win32' ? process.env.APPDATA || path.join(os.homedir(), 'AppData/Roaming') : path.join(os.homedir(), '.config');
  const directory = path.join(base, 'Aglit Computer Use', 'native-devices');
  fs.mkdirSync(directory, {recursive:true, mode:0o700});
  if (fs.realpathSync(directory) !== directory || fs.lstatSync(directory).isSymbolicLink()) throw Error('Original native computer directory required');
  const file = path.join(directory, createHash('sha256').update(origin).digest('hex')+'.json');
  const read = () => {
    const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    try {
      const st = fs.fstatSync(fd);
      if (!st.isFile() || st.nlink !== 1 || st.size > 16384 ||
          process.platform !== 'win32' && (st.uid !== process.getuid() || st.mode & 0o077)) throw Error('Private native computer identity required');
      const value = JSON.parse(fs.readFileSync(fd,'utf8'));
      if (Object.keys(value).sort().join(',') !== 'deviceId,kind,origin,profile' || value.kind !== 'aglit-native-computer-v1' ||
          value.origin !== origin || typeof value.deviceId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/.test(value.deviceId)) throw Error('Native computer identity differs');
      if (value.profile !== profile) throw Error('This computer is already enrolled from another profile. Use its original installation; another employee requires a separate VM.');
      return value;
    } finally { fs.closeSync(fd); }
  };
  return {file, origin, profile, read};
}

function resolveNativeComputerIdentity(profile, origin, savedDeviceId) {
  const record = nativeIdentityRecord(fs.realpathSync(profile), origin);
  const {file} = record;
  function read() {
    const value = record.read();
    if (savedDeviceId && value.deviceId !== savedDeviceId) throw Error('Original native device identity changed');
    return value.deviceId;
  }
  try { return read(); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const value = {kind:'aglit-native-computer-v1',origin:record.origin,profile:record.profile,deviceId:savedDeviceId || randomUUID()};
  const temporary = file+'.'+randomUUID();
  try {
    fs.writeFileSync(temporary,JSON.stringify(value),{flag:'wx',mode:0o600});
    try { fs.linkSync(temporary,file); } catch (error) { if (error.code !== 'EEXIST') throw error; }
  } finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); }
  return read();
}
// Called only from the confirmed reset on the next native launch. Retain the
// original profile binding, and make a retry after the rename idempotent.
function rotateRetiredComputerIdentity(profile, origin, previousId, nextId) {
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(nextId)) throw Error('New native device UUID required');
  const record = nativeIdentityRecord(profile, origin);
  const value = record.read();
  if (value.deviceId === nextId) return;
  if (value.deviceId !== previousId) throw Error('Original native device identity changed');
  const temporary = record.file + '.' + randomUUID();
  fs.writeFileSync(temporary, JSON.stringify({...value, deviceId:nextId}), {flag:'wx',mode:0o600});
  try { fs.renameSync(temporary, record.file); }
  finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); }
}
// A VM computer's identity lives in its own profile and is bound to the VM's
// private enrolment record (one per VM, see cli/src/mini-computer-installation.cjs),
// never to the hostname: every VM made from one image shares a hostname.
// keepSaved: the earlier id is kept only when this computer already published
// itself under it; an enrolment that changed (a copied disk) starts again.
function resolveMiniComputerIdentity(profile, ownerSha256, savedDeviceId, keepSaved) {
  if (!/^[a-f0-9]{64}$/.test(ownerSha256)) throw Error('Original mini computer enrolment required');
  const file = path.join(fs.realpathSync(profile), 'mini-computer-identity.json');
  let value = null;
  try {
    const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    try {
      const st = fs.fstatSync(fd);
      if (!st.isFile() || st.nlink !== 1 || st.size > 4096 ||
          process.platform !== 'win32' && (st.uid !== process.getuid() || st.mode & 0o077)) throw Error('Private mini computer identity required');
      value = JSON.parse(fs.readFileSync(fd, 'utf8'));
    } finally { fs.closeSync(fd); }
    if (Object.keys(value).sort().join(',') !== 'deviceId,kind,ownerSha256' || value.kind !== 'aglit-mini-computer-identity-v1' ||
        !/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/.test(value.deviceId)) throw Error('Mini computer identity differs');
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (value && value.ownerSha256 === ownerSha256) return {deviceId: value.deviceId, rotated: false};
  const deviceId = !value && keepSaved && savedDeviceId ? savedDeviceId : randomUUID();
  const temporary = file + '.' + randomUUID();
  fs.writeFileSync(temporary, JSON.stringify({kind:'aglit-mini-computer-identity-v1', ownerSha256, deviceId}), {flag:'wx', mode:0o600});
  try { fs.renameSync(temporary, file); }
  finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); }
  return {deviceId, rotated: Boolean(value)};
}
module.exports = {resolveNativeComputerIdentity, nativeIdentityRecord, rotateRetiredComputerIdentity, resolveMiniComputerIdentity};
