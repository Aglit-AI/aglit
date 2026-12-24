'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {promisify} = require('node:util');
const run = promisify(require('node:child_process').execFile);
const {drivePaths} = require('./folder-sync-storage.cjs');
const {functions:windowsFunctions,script:windowsScript} = require('./aglit-drive-windows.cjs');
const macScript = require('./aglit-drive-macos.cjs');

// One best-effort setup per user/root in this process. Other native profiles
// converge using collision-safe OS operations; no daemon or scheduled job.
function createDriveDiscovery(options = {}) {
 const platform = options.platform ?? process.platform, home = options.home ?? os.homedir();
 const io = options.fs ?? fs, execute = options.run ?? run;

 let pending;
 return function setup() {
  if (pending) return pending;
  const layout = drivePaths(home);
  const root = platform === 'win32' ? layout.explorerRoot : layout.root;
  const label = platform === 'win32' ? 'Aglit Drive' : layout.label;
  pending = (async () => {
   if (!['win32','darwin'].includes(platform)) return {status:'skipped',reason:'unsupported-platform'};
   if (!options.home && (platform === 'darwin' && process.getuid?.() === 0 ||
      platform === 'win32' && /^(SYSTEM|LOCAL SERVICE|NETWORK SERVICE)$/i.test(os.userInfo().username)))
    return {status:'skipped',reason:'service-account'};
   // Embedded Darwin runtimes are not necessarily a macOS desktop.
   if (platform === 'darwin' && options.platform === undefined) {
    try { await io.access('/usr/bin/osascript'); } catch { return {status:'skipped',reason:'no-native-desktop'}; }
   }
   if (platform === 'win32') {
    const parent = path.dirname(root);
    await io.mkdir(parent,{recursive:true,mode:0o700});
    if ((await io.lstat(parent)).isSymbolicLink() || (await io.realpath(parent)).toLowerCase() !== parent.toLowerCase())
     throw Error('Original drive parent required');
   }
   await io.mkdir(root,{recursive:true,mode:0o700});
   const stat = await io.lstat(root);
   const canonical = await io.realpath(root), expected = path.resolve(root);
   if (!stat.isDirectory() || stat.isSymbolicLink() ||
       (platform === 'win32' ? canonical.toLowerCase() !== expected.toLowerCase() : canonical !== expected))
    throw Error('Original Aglit Drive folder required');
   const env = {};
   for (const key of ['SystemRoot','WINDIR','USERPROFILE','LOCALAPPDATA','APPDATA','HOME','TMP','TEMP','PATH','PATHEXT','ComSpec','LANG','LC_ALL'])
    if (process.env[key]) env[key] = process.env[key];
   env.AGLIT_DRIVE_LABEL = label; env.AGLIT_DRIVE_ROOT = root; env.AGLIT_DRIVE_HOME = home;
   const executable = platform === 'win32' ? path.win32.join(env.SystemRoot || 'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe') : '/usr/bin/osascript';
   const args = platform === 'win32' ? ['-NoProfile','-NonInteractive','-Command',windowsScript] : ['-l','JavaScript','-e',macScript];
   const result = await execute(executable,args,{env,windowsHide:true,timeout:20000,maxBuffer:65536});
   const output = JSON.parse(result.stdout.trim());
   if (!output || !['ready','partial','collision','skipped'].includes(output.status)) throw Error('Invalid Aglit Drive setup response');
   return output;
  })().catch(error => {pending = undefined; throw error;});
  return pending;
 };
}
const ensureAglitDrive = createDriveDiscovery();
module.exports = {ensureAglitDrive,createDriveDiscovery,windowsFunctions,windowsScript,macScript};
