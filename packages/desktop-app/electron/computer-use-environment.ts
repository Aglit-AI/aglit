import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

// This runs before Desktop/API environment imports. Login items reconstruct the
// same CLI owner from signed package metadata and its original private receipt.
const environments = require('../../cli/src/environment.cjs');
const desktopIdentities = require('../shared/desktop-environment.cjs');
const packaged = Boolean(process.versions.electron && !process.defaultApp && process.resourcesPath);
const metadata = packaged ? JSON.parse(fs.readFileSync(path.join(process.resourcesPath,
  fs.existsSync(path.join(process.resourcesPath, 'app.asar')) ? 'app.asar/package.json' : 'app/package.json'), 'utf8')) : null;
const identity = metadata?.aglitDesktopEnvironment ? desktopIdentities.validate(metadata.aglitDesktopEnvironment) : null;
const environment = environments.current(identity?.environment || 'production');
const base = process.platform === 'darwin' ? path.join(os.homedir(), 'Library/Application Support') :
  process.platform === 'win32' ? process.env.APPDATA || path.join(os.homedir(), 'AppData/Roaming') : path.join(os.homedir(), '.config');
const development = require('../shared/computer-use-development.cjs').readComputerUseDevelopment();
const root = development?.root ?? environments.installationRoot(base, environment.name);
const same = (a: string, b: string): boolean => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
const initialRuntime = path.join(root, 'runtime');
const generationRelative = path.relative(path.join(root, 'runtimes'), process.execPath).split(path.sep);
// Generations are created by the same npm updater. The private receipt below
// must still select this exact executable; sibling/stale generations reject.
const generationLaunch = /^\d+\.\d+\.\d+-[A-Za-z0-9]{6}$/.test(generationRelative[0] || '') && generationRelative[1] === 'runtime';
const installedLaunch = same(process.execPath.slice(0, initialRuntime.length + 1), initialRuntime + path.sep) || generationLaunch;
const requested = process.argv.includes('--computer-use');
export let scopedComputerUseRoot: string | null = null;
export const physicalComputerUseRoot: string = root;
// Mini Computer has a different, authenticated guest bootstrap and never adopts
// a physical CLI receipt, including when launched from a shared runtime payload.
if (!process.argv.includes('--aglit-mini-computer-cli') && (requested || installedLaunch)) {
  if (identity && (development || !installedLaunch)) throw new Error('Scoped Computer Use requires its original installed runtime');
  if (process.env.AGLIT_CLI_ENVIRONMENT && process.env.AGLIT_CLI_ENVIRONMENT !== environment.name ||
      identity && process.env.AGLIT_DESKTOP_ENVIRONMENT && process.env.AGLIT_DESKTOP_ENVIRONMENT !== environment.name ||
      !identity && !development && process.env.AGLIT_DESKTOP_ENVIRONMENT)
    throw new Error('Computer Use package environment differs');
  if (identity && (process.env.NODE_ENV === 'development' || process.env.AGLIT_SUPERVISED_GENERATION === '1'))
    throw new Error('Scoped Computer Use requires its installed production-mode bootstrap');
  if (fs.existsSync(path.join(root, 'uninstalling.json'))) throw new Error('Computer Use is uninstalling');
  if (process.env.AGLIT_LOCAL_GUEST === '1' || process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID)
    throw new Error('Computer Use cannot adopt a guest or launch-supplied identity');
  const rootStat = fs.lstatSync(root);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink() || !same(fs.realpathSync(root), root) ||
      process.platform !== 'win32' && (rootStat.uid !== process.getuid?.() || rootStat.mode & 0o077))
    throw new Error('Private native Computer Use installation required');
  const receiptFile = path.join(root, 'installation.json'), receiptStat = fs.lstatSync(receiptFile);
  if (!receiptStat.isFile() || receiptStat.isSymbolicLink() || receiptStat.nlink !== 1 || receiptStat.size > 65536 ||
      !same(fs.realpathSync(receiptFile), receiptFile) || process.platform !== 'win32' && (receiptStat.uid !== process.getuid?.() || receiptStat.mode & 0o077))
    throw new Error('Private Computer Use installation receipt required');
  const receipt = JSON.parse(fs.readFileSync(receiptFile, 'utf8'));
  const profile = path.join(root, development ? 'profile' : environment.profileName);
  if (receipt.kind !== (development ? 'aglit-computer-use-development-v1' : 'aglit-computer-use-installation-v1') || receipt.root !== root ||
      receipt.profile !== profile || (receipt.environment || 'production') !== environment.name ||
      !same(fs.realpathSync(receipt.executable), fs.realpathSync(process.execPath)))
    throw new Error('Computer Use installation identity differs');
  if (identity) {
    // The CLI checks the publisher before installation. Reconstructing an OS
    // login-item launch must additionally reject a differently branded payload.
    if (path.basename(process.execPath) !== environment.productName + (process.platform === 'win32' ? '.exe' : ''))
      throw new Error('Scoped Computer Use executable differs');
    if (process.platform === 'darwin') {
      const bundle = path.resolve(process.execPath, '../../..');
      const bundleId = execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleIdentifier', path.join(bundle, 'Contents/Info.plist')],
        { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
      if (bundleId !== identity.appId) throw new Error('Scoped Computer Use application identity differs');
    }
    const build = JSON.parse(fs.readFileSync(path.join(process.resourcesPath, 'app.asar.unpacked/dist-electron/desktop-app/build-info.json'), 'utf8'));
    if (build.computerUseEnvironmentVersion !== 1 || build.computerUseControlVersion !== 1 ||
        build.gitCommit !== receipt.sourceCommit || build.version !== receipt.version || build.dirty !== false || build.runtimeMinified !== true)
      throw new Error('Qualified environment-aware Computer Use runtime required');
    for (const key of ['AGLIT_USER_DATA_PATH', 'AGLIT_ELECTRON_USER_DATA_PATH'])
      if (process.env[key] && !same(path.resolve(process.env[key]!), profile)) throw new Error('Conflicting Computer Use profile');
    const origins = {
      AGLIT_PUBLIC_API_URL: identity.appOrigin + '/api', AGLIT_PUBLIC_API_BASE_URL: identity.appOrigin + '/api',
      PUBLIC_API_URL: identity.appOrigin + '/api', AGLIT_REMOTE_MANAGEMENT_URL: identity.appOrigin + '/api',
      AGLIT_REMOTE_APP_HOST: new URL(identity.appOrigin).hostname,
    };
    for (const [key, expected] of Object.entries(origins))
      if (process.env[key] && process.env[key] !== expected) throw new Error('Conflicting Computer Use account origin');
    process.env.AGLIT_DESKTOP_ENVIRONMENT = identity.environment;
    process.env.AGLIT_CLI_ENVIRONMENT = identity.environment;
  }
  if (development) Object.assign(process.env, require('../shared/computer-use-development.cjs').resolveComputerUseDevelopmentNativeEnvironment());
  if (!same(fs.realpathSync(profile), profile) || fs.lstatSync(profile).isSymbolicLink()) throw new Error('Original Computer Use profile required');
  if (!requested) process.argv.push('--computer-use');
  const portsFile = path.join(root, 'runtime-ports.json');
  const scopedPorts = identity ? [identity.apiPort, identity.apiPort + 1, identity.apiPort + 2, identity.apiPort + 3, identity.apiPort + 4] : null;
  let ports = development?.ports ?? scopedPorts ?? [49117, 49118, 49119, 49120, 49121];
  if (!development && fs.existsSync(portsFile)) {
    const stat = fs.lstatSync(portsFile);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 1024 ||
        process.platform !== 'win32' && (stat.uid !== process.getuid?.() || stat.mode & 0o077)) throw new Error('Private runtime ports required');
    ports = JSON.parse(fs.readFileSync(portsFile, 'utf8'));
    if (!Array.isArray(ports) || ports.length !== 5 || new Set(ports).size !== 5 || ports.some((port: number) => !Number.isInteger(port) || port < 1024 || port > 65535) ||
        scopedPorts && ports.some((port: number, index: number) => port !== scopedPorts[index])) throw new Error('Runtime ports differ');
  }
  if (identity) for (const [key, expected] of Object.entries({
    SERVER_PORT: String(ports[0]), REMOTE_ACCESS_SERVER_PORT: String(ports[1]), REMOTE_CHAT_PORT: String(ports[2]),
    REMOTE_WEBHOOK_PORT: String(ports[3]), ELECTRON_BRIDGE_PORT: String(ports[4]),
  })) if (process.env[key] && process.env[key] !== expected) throw new Error('Conflicting Computer Use runtime ports');
  Object.assign(process.env, {
    // This validated physical-host install may create transport only after its
    // normal authenticated enablement and local OS approval.
    AGLIT_REMOTE_ACCESS_ENABLED: '1',
    AGLIT_USER_DATA_PATH: receipt.profile, AGLIT_ELECTRON_USER_DATA_PATH: receipt.profile,
    AGLIT_SDK_IPC_DIR: path.join(receipt.profile, 'ipc'), AGLIT_SDK_IPC_CONFIG_PATH: path.join(receipt.profile, 'ipc/sdk-ipc.json'),
    AGLIT_API_SDK_IPC_DIR: path.join(receipt.profile, 'ipc'), AGLIT_API_SDK_IPC_CONFIG_PATH: path.join(receipt.profile, 'ipc/sdk-ipc.json'),
    ...(development ? { AGLIT_DISABLE_LOCAL_SDK_IPC: '0', AGLIT_SUPERVISED_GENERATION: '0' } : {}),
    SERVER_PORT: String(ports[0]), REMOTE_ACCESS_SERVER_PORT: String(ports[1]), REMOTE_CHAT_PORT: String(ports[2]),
    REMOTE_WEBHOOK_PORT: String(ports[3]), ELECTRON_BRIDGE_PORT: String(ports[4]),
  });
  if (identity) scopedComputerUseRoot = root;
  // A Windows logon task or Dev watcher can start the interactive runtime at
  // BelowNormal. Restore the default before the API, VM or provider inherits
  // that priority. Leave explicit resource limits and background jobs alone.
  if ((packaged || development) && process.platform === 'win32' && process.type === 'browser' &&
      process.env.AGLIT_LOW_RESOURCE_ACTIVE !== '1') {
    try {
      if (os.getPriority() === os.constants.priority.PRIORITY_BELOW_NORMAL) {
        os.setPriority(os.constants.priority.PRIORITY_NORMAL);
        if (os.getPriority() !== os.constants.priority.PRIORITY_NORMAL)
          console.warn('[ComputerUse] Windows retained the inherited process priority');
      }
    } catch {
      // A Windows job policy may prevent the change. Startup must still proceed.
      console.warn('[ComputerUse] Windows process priority could not be normalized');
    }
  }
}
