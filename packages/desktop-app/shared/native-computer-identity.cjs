"use strict";
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {createHash, randomUUID} = require('node:crypto');

// One native OS installation per account-server environment. VM guests have
// their own OS storage; mobile and Host VM employee selection do not use this.
function resolveNativeComputerIdentity(profile, origin, savedDeviceId) {
  profile = fs.realpathSync(profile);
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
      if (savedDeviceId && value.deviceId !== savedDeviceId) throw Error('Original native device identity changed');
      return value.deviceId;
    } finally { fs.closeSync(fd); }
  };
  try { return read(); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const value = {kind:'aglit-native-computer-v1',origin,profile,deviceId:savedDeviceId || randomUUID()};
  const temporary = file+'.'+randomUUID();
  try {
    fs.writeFileSync(temporary,JSON.stringify(value),{flag:'wx',mode:0o600});
    try { fs.linkSync(temporary,file); } catch (error) { if (error.code !== 'EEXIST') throw error; }
  } finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); }
  return read();
}
module.exports = {resolveNativeComputerIdentity};
