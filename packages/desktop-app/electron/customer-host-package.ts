import fs from 'node:fs';
import path from 'node:path';

export const CUSTOMER_HOST_PROFILE_NAME = 'Aglit Customer Host';
let configuredProfile: string | undefined;
export function isPrivateCustomerProfile(profile: string): boolean {
  try {
    const stat = fs.lstatSync(profile);
    return (
      stat.isDirectory() &&
      !stat.isSymbolicLink() &&
      (stat.mode & 0o077) === 0 &&
      (!process.getuid || stat.uid === process.getuid()) &&
      fs.realpathSync(profile) === path.resolve(profile)
    );
  } catch {
    return false;
  }
}
export function isCustomerHostPackage(runtime: {
  packaged: boolean;
  platform: string;
  resourcesPath?: string;
}): boolean {
  if (!runtime.packaged || runtime.platform !== 'darwin' || !runtime.resourcesPath) return false;
  try {
    const plist = fs.readFileSync(path.join(runtime.resourcesPath, '..', 'Info.plist'), 'utf8');
    // Preserve the isolated legacy customer bundle. New customer releases retain
    // the standard app identity, so the same signed app can run managed or personal.
    if (/<key>CFBundleIdentifier<\/key>\s*<string>ai\.aglit\.customer-host<\/string>/.test(plist)) return true;
    if (!/<key>CFBundleIdentifier<\/key>\s*<string>ai\.aglit\.desktop<\/string>/.test(plist) ||
        hasManagedCustomerEnvironment() || process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID) return false;
    const entryPath = path.join(runtime.resourcesPath, 'customer-host-entry.json');
    const stat = fs.lstatSync(entryPath);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 16384) return false;
    const entry = JSON.parse(fs.readFileSync(entryPath, 'utf8'));
    // This signed package marker selects a private profile only. It grants no
    // owner, device, guest, inference or publishing authority.
    const expected: Record<string, unknown> = {
      kind: 'aglit-customer-host-entry', runtimeMode: 'production', managedIdentity: false,
      anywhereAccessDefault: false, guestActivationDefault: false, hostLeaseMounted: true,
      sessionRevocationMounted: true, protectedAccountsMounted: true,
    };
    return Boolean(entry && typeof entry === 'object' && !Array.isArray(entry) &&
      Object.keys(entry).length === Object.keys(expected).length + 2 &&
      Object.entries(expected).every(([key, value]) => entry[key] === value) &&
      typeof entry.sourceCommit === 'string' && /^[a-f0-9]{40}$/.test(entry.sourceCommit) &&
      typeof entry.version === 'string' && /^\d+\.\d+\.\d+$/.test(entry.version));
  } catch {
    return false;
  }
}
export function hasManagedCustomerEnvironment(): boolean {
  return (
    ['AGLIT_MANAGED_DEVICE', 'AGLIT_MANAGED_RUNTIME', 'AGLIT_LOCAL_GUEST'].some(
      key => Boolean(process.env[key]) && !['0', 'false'].includes(process.env[key]!.toLowerCase())
    ) ||
    [
      'AGLIT_MANAGED_DEVICE_ID',
      'AGLIT_DEPLOY_GENERATION_ID',
      'AGLIT_RUNTIME_SUPERVISOR_MAIN_PORT',
    ].some(key => Boolean(process.env[key]))
  );
}
export function assertFreshCustomerProfileEnvironment() {
  if (
    hasManagedCustomerEnvironment() ||
    (!configuredProfile &&
      [
        'AGLIT_USER_DATA_PATH',
        'AGLIT_ELECTRON_USER_DATA_PATH',
        'AGLIT_API_SDK_IPC_CONFIG_PATH',
        'AGLIT_SDK_IPC_CONFIG_PATH',
        'AGLIT_SDK_IPC_DIR',
        'AGLIT_REMOTE_ACCESS_DEVICE_ID',
      ].some(key => Boolean(process.env[key]))) ||
    (configuredProfile &&
      (process.env.AGLIT_USER_DATA_PATH !== configuredProfile ||
        process.env.AGLIT_ELECTRON_USER_DATA_PATH !== configuredProfile ||
        process.env.AGLIT_API_SDK_IPC_CONFIG_PATH !==
          path.join(configuredProfile, 'ipc', 'sdk-ipc.json') ||
        process.env.AGLIT_SDK_IPC_CONFIG_PATH !==
          path.join(configuredProfile, 'ipc', 'sdk-ipc.json') ||
        process.env.AGLIT_SDK_IPC_DIR !== path.join(configuredProfile, 'ipc'))) ||
    process.env.NODE_ENV === 'development' ||
    process.env.AGLIT_RUNTIME_MODE === 'development'
  ) {
    const error = new Error('Customer package cannot inherit another runtime profile or identity');
    Object.assign(error, { code: 'AGLIT_CUSTOMER_PROFILE_DENIED' });
    throw error;
  }
}
export function configureCustomerHostProfile(app: {
  isPackaged: boolean;
  getPath(name: string): string;
  setName(name: string): void;
  setPath(name: string, value: string): void;
}): boolean {
  if (
    !isCustomerHostPackage({
      packaged: app.isPackaged,
      platform: process.platform,
      resourcesPath: process.resourcesPath,
    })
  )
    return false;
  try {
    assertFreshCustomerProfileEnvironment();
    app.setName(CUSTOMER_HOST_PROFILE_NAME);
    // Select the dedicated OS profile before shared storage imports initialize.
    const profile = path.join(app.getPath('appData'), CUSTOMER_HOST_PROFILE_NAME);
    fs.mkdirSync(profile, { recursive: true, mode: 0o700 });
    if (!isPrivateCustomerProfile(profile)) {
      const error = new Error('Customer profile must be a private canonical directory');
      Object.assign(error, { code: 'AGLIT_CUSTOMER_PROFILE_DENIED' });
      throw error;
    }
    app.setPath('userData', profile);
    process.env.AGLIT_USER_DATA_PATH = profile;
    process.env.AGLIT_ELECTRON_USER_DATA_PATH = profile;
    process.env.AGLIT_SDK_IPC_DIR = path.join(profile, 'ipc');
    process.env.AGLIT_SDK_IPC_CONFIG_PATH = path.join(profile, 'ipc', 'sdk-ipc.json');
    process.env.AGLIT_API_SDK_IPC_CONFIG_PATH = process.env.AGLIT_SDK_IPC_CONFIG_PATH;
    process.env.AGLIT_CUSTOMER_VM_ONLY_HOST = '1';
    configuredProfile = profile;
    return true;
  } catch (cause) {
    const error = new Error('Customer profile initialization denied');
    Object.assign(error, { code: 'AGLIT_CUSTOMER_PROFILE_DENIED', cause });
    throw error;
  }
}
