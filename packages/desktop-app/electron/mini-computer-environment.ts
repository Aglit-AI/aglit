import path from 'node:path';

// A separate native entry, never an exception to physical Computer Use's
// prohibition on adopting a guest. Native ownership is checked before API imports.
const contract = require('../../cli/src/mini-computer-installation.cjs');
const requested = process.argv.includes('--aglit-mini-computer-cli');
export const miniComputerCliRuntime: Readonly<{
  root:string;profile:string;ownerSha256:string;owner:Record<string,unknown>;installation:Record<string,unknown>;
}> | null = requested ? contract.runtimeContext(process.execPath) : null;
if (miniComputerCliRuntime) {
  if (process.argv.includes('--computer-use') || process.env.AGLIT_MANAGED_DEVICE === '1' || process.env.AGLIT_MANAGED_RUNTIME === '1')
    throw Error('Mini computer, managed employee and physical Computer Use launches must remain separate');
  const profile = miniComputerCliRuntime.profile;
  Object.assign(process.env, {
    // Permit the existing authenticated, OS-approved Anywhere Access flow.
    // Installation initializes its setting off; account IDs never enable it.
    AGLIT_LOCAL_GUEST:'1', AGLIT_LOCAL_GUEST_REMOTE_PUBLISHING_ENABLED:'1',
    AGLIT_REMOTE_ACCESS_ENABLED:'1', AGLIT_REMOTE_ACCESS_DEVICE_ID:'', AGLIT_MANAGED_DEVICE_ID:'',
    AGLIT_MANAGED_DEVICE:'0', AGLIT_MANAGED_RUNTIME:'0', AGLIT_RUNTIME_MODE:'production', NODE_ENV:'production',
    AGLIT_USER_DATA_PATH:profile, AGLIT_ELECTRON_USER_DATA_PATH:profile,
    AGLIT_SDK_IPC_DIR:path.join(profile,'ipc'), AGLIT_SDK_IPC_CONFIG_PATH:path.join(profile,'ipc/sdk-ipc.json'),
    AGLIT_API_SDK_IPC_CONFIG_PATH:path.join(profile,'ipc/sdk-ipc.json'),
  });
  // The supervisor owns the stable listeners and launches each generation on its
  // own isolated ports; overwriting them leaves every health probe unanswered.
  if (process.env.AGLIT_SUPERVISED_GENERATION !== '1') Object.assign(process.env, {
    SERVER_PORT:'49117', REMOTE_ACCESS_SERVER_PORT:'49118', REMOTE_CHAT_PORT:'49119',
    REMOTE_WEBHOOK_PORT:'49120', ELECTRON_BRIDGE_PORT:'49121',
  });
}
