'use strict';

// Session plumbing only. A supplied environment is not proof of native launch
// custody. Callers must separately bind/revalidate the original launch context
// and overlay its certified public settings before starting a command.
const sessionNames = [
  'HOME', 'USER', 'LOGNAME', 'SHELL', 'PATH', 'TMPDIR', 'TEMP', 'TMP',
  'LANG', 'LANGUAGE', 'LC_ALL', 'LC_CTYPE', 'LC_NUMERIC', 'LC_TIME',
  'LC_COLLATE', 'LC_MONETARY', 'LC_MESSAGES', 'LC_PAPER', 'LC_NAME',
  'LC_ADDRESS', 'LC_TELEPHONE', 'LC_MEASUREMENT', 'LC_IDENTIFICATION',
  'SSH_AUTH_SOCK',
];
const windowsNames = [
  'SystemRoot', 'SystemDrive', 'WINDIR', 'COMSPEC', 'PATHEXT',
  'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA',
  // NuGet/MSBuild use these Windows installation roots during native restore.
  'ProgramData', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432',
  'ALLUSERSPROFILE', 'PUBLIC', 'USERNAME', 'USERDOMAIN',
];

/** Construct a fresh bounded environment; never inherit API/runtime variables. */
function sessionCommandEnvironment({ environment, platform = process.platform } = {}) {
  if (!environment || typeof environment !== 'object' || Array.isArray(environment) ||
      !['aix', 'darwin', 'freebsd', 'linux', 'openbsd', 'sunos', 'win32', 'android', 'netbsd'].includes(platform)) {
    throw Error('Explicit session environment and supported platform required');
  }
  const windows = platform === 'win32';
  const names = [...sessionNames, ...(windows ? windowsNames : [])];
  const canonical = new Map(names.map(name => [windows ? name.toUpperCase() : name, name]));
  const result = Object.create(null);
  let total = 0;
  // Windows keys are case insensitive; reject ambiguous aliases rather than
  // allowing enumeration order to select which PATH or user directory wins.
  for (const key of Object.getOwnPropertyNames(environment)) {
    const name = canonical.get(windows ? key.toUpperCase() : key);
    if (!name) continue;
    const descriptor = Object.getOwnPropertyDescriptor(environment, key);
    if (!descriptor || !Object.hasOwn(descriptor, 'value')) throw Error('Session environment accessor is unsupported');
    const value = descriptor.value;
    if (value === undefined) continue;
    if (Object.hasOwn(result, name) || typeof value !== 'string' || value.length > 32768 || /[\0\r\n]/.test(value)) {
      throw Error('Invalid or ambiguous session environment value');
    }
    total += Buffer.byteLength(name) + Buffer.byteLength(value) + 2;
    if (total > 65536) throw Error('Session environment exceeds bound');
    result[name] = value;
  }
  return Object.freeze(result);
}

module.exports = { sessionCommandEnvironment };
