import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Run before API imports read their port/profile constants. Login-item launches
// must reconstruct the same isolated owner without relying on inherited env.
const base = process.platform === 'darwin' ? path.join(os.homedir(), 'Library/Application Support') :
  process.platform === 'win32' ? process.env.APPDATA || path.join(os.homedir(), 'AppData/Roaming') : path.join(os.homedir(), '.config');
const development = require('../shared/computer-use-development.cjs').readComputerUseDevelopment();
if (development) Object.assign(process.env, require('../shared/computer-use-development.cjs').resolveComputerUseDevelopmentNativeEnvironment());
const root = development?.root ?? path.join(base, 'Aglit Computer Use');
const installedLaunch = process.execPath.startsWith(path.join(root, 'runtime') + path.sep);
// macOS login items launch the main app without Windows-style arguments.
if (process.argv.includes('--computer-use') || installedLaunch) {
  if (fs.existsSync(path.join(root, 'uninstalling.json'))) throw new Error('Computer Use is uninstalling');
  if (['AGLIT_MANAGED_DEVICE', 'AGLIT_MANAGED_RUNTIME', 'AGLIT_LOCAL_GUEST'].some(key => process.env[key] === '1') ||
      process.env.AGLIT_MANAGED_DEVICE_ID || process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID)
    throw new Error('Computer Use cannot adopt a managed guest identity');
  if (fs.lstatSync(root).isSymbolicLink()) throw new Error('Native Computer Use installation required');
  const receipt = JSON.parse(fs.readFileSync(path.join(root, 'installation.json'), 'utf8'));
  if (receipt.kind !== (development ? 'aglit-computer-use-development-v1' : 'aglit-computer-use-installation-v1') || receipt.root !== root ||
      receipt.profile !== path.join(root, 'profile') || fs.realpathSync(receipt.executable) !== fs.realpathSync(process.execPath))
    throw new Error('Computer Use installation identity differs');
  if (!process.argv.includes('--computer-use')) process.argv.push('--computer-use');
  const portsFile = path.join(root, 'runtime-ports.json');
  let ports = development?.ports ?? [49117, 49118, 49119, 49120, 49121];
  if (!development && fs.existsSync(portsFile)) {
    const stat = fs.lstatSync(portsFile);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 1024 ||
        process.platform !== 'win32' && (stat.uid !== process.getuid?.() || stat.mode & 0o077)) throw new Error('Private runtime ports required');
    ports = JSON.parse(fs.readFileSync(portsFile, 'utf8'));
    if (!Array.isArray(ports) || ports.length !== 5 || new Set(ports).size !== 5 || ports.some((port: number) => !Number.isInteger(port) || port < 1024 || port > 65535)) throw new Error('Runtime ports differ');
  }
  Object.assign(process.env, {
    // This validated physical-host install may create transport after authenticated enablement.
    AGLIT_REMOTE_ACCESS_ENABLED: '1',
    AGLIT_USER_DATA_PATH: receipt.profile, AGLIT_ELECTRON_USER_DATA_PATH: receipt.profile,
    AGLIT_SDK_IPC_DIR: path.join(receipt.profile, 'ipc'),
    AGLIT_SDK_IPC_CONFIG_PATH: path.join(receipt.profile, 'ipc/sdk-ipc.json'),
    AGLIT_API_SDK_IPC_DIR: path.join(receipt.profile, 'ipc'),
    AGLIT_API_SDK_IPC_CONFIG_PATH: path.join(receipt.profile, 'ipc/sdk-ipc.json'),
    ...(development ? { AGLIT_DISABLE_LOCAL_SDK_IPC: '0', AGLIT_SUPERVISED_GENERATION: '0' } : {}),
    SERVER_PORT: String(ports[0]), REMOTE_ACCESS_SERVER_PORT: String(ports[1]), REMOTE_CHAT_PORT: String(ports[2]),
    REMOTE_WEBHOOK_PORT: String(ports[3]), ELECTRON_BRIDGE_PORT: String(ports[4]),
  });
}
