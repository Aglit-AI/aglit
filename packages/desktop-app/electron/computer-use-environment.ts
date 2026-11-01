import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Run before API imports read their port/profile constants. Login-item launches
// must reconstruct the same isolated owner without relying on inherited env.
const base = process.platform === 'darwin' ? path.join(os.homedir(), 'Library/Application Support') :
  process.platform === 'win32' ? process.env.APPDATA || path.join(os.homedir(), 'AppData/Roaming') : path.join(os.homedir(), '.config');
const development = require('../shared/computer-use-development.cjs').readComputerUseDevelopment();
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
  Object.assign(process.env, {
    // This validated physical-host install may create transport after authenticated enablement.
    AGLIT_REMOTE_ACCESS_ENABLED: '1',
    AGLIT_USER_DATA_PATH: receipt.profile, AGLIT_ELECTRON_USER_DATA_PATH: receipt.profile,
    AGLIT_SDK_IPC_DIR: path.join(receipt.profile, 'ipc'),
    AGLIT_SDK_IPC_CONFIG_PATH: path.join(receipt.profile, 'ipc/sdk-ipc.json'),
    SERVER_PORT: String(development?.ports[0] ?? 49117), REMOTE_ACCESS_SERVER_PORT: String(development?.ports[1] ?? 49118), REMOTE_CHAT_PORT: String(development?.ports[2] ?? 49119),
    REMOTE_WEBHOOK_PORT: String(development?.ports[3] ?? 49120), ELECTRON_BRIDGE_PORT: String(development?.ports[4] ?? 49121),
  });
}
