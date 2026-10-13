import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

export const CUSTOMER_HOST_PROFILE_NAME = 'Aglit Customer Host';
let configuredProfile: string | undefined;
export function isPrivateCustomerProfile(profile: string): boolean {
  try {
    const stat = fs.lstatSync(profile);
    if (process.platform === 'win32') {
      if (!stat.isDirectory() || stat.isSymbolicLink() || fs.realpathSync(profile).toLowerCase() !== path.resolve(profile).toLowerCase()) return false;
      return windowsProfileAcl(profile,false);
    }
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
  if (!runtime.packaged || !['darwin','win32'].includes(runtime.platform) || !runtime.resourcesPath) return false;
  try {
    if (runtime.platform === 'darwin') {
    const plist = fs.readFileSync(path.join(runtime.resourcesPath, '..', 'Info.plist'), 'utf8');
    // Preserve the isolated legacy customer bundle. New customer releases retain
    // the standard app identity, so the same signed app can run managed or personal.
    if (/<key>CFBundleIdentifier<\/key>\s*<string>ai\.aglit\.customer-host<\/string>/.test(plist)) return true;
    if (!/<key>CFBundleIdentifier<\/key>\s*<string>ai\.aglit\.desktop<\/string>/.test(plist) ||
        hasManagedCustomerEnvironment() || process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID) return false;
    } else {
      if (path.basename(process.execPath).toLowerCase() !== 'aglit ai.exe' ||
          fs.realpathSync(runtime.resourcesPath).toLowerCase() !== path.join(path.dirname(fs.realpathSync(process.execPath)),'resources').toLowerCase() ||
          hasManagedCustomerEnvironment() || process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID) return false;
    }
    const entryPath = path.join(runtime.resourcesPath, 'customer-host-entry.json');
    const stat = fs.lstatSync(entryPath);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 16384) return false;
    const entry = JSON.parse(fs.readFileSync(entryPath, 'utf8'));
    // This packaged marker selects a private profile only (Windows may be unsigned). It grants no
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
    const existingProfile = fs.existsSync(profile);
    fs.mkdirSync(profile, { recursive: true, mode: 0o700 });
    if (process.platform === 'win32' && !windowsProfileAcl(profile,!existingProfile)) throw new Error('Private native Windows profile required');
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

/** Windows has ACLs rather than POSIX mode bits. Never repair an existing profile. */
function windowsProfileAcl(profile: string, created: boolean): boolean {
  try {
    if (!process.env.SystemRoot || !/^[A-Za-z]:\\[^\r\n]+$/.test(process.env.SystemRoot)) return false;
    const script = String.raw`
$ErrorActionPreference='Stop'
$r=[Console]::In.ReadToEnd() | ConvertFrom-Json
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
$item=Get-Item -LiteralPath $r.path -Force
if (!$item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Private profile required' }
if ($r.created) {
 $acl=New-Object Security.AccessControl.DirectorySecurity
 $acl.SetOwner($sid); $acl.SetAccessRuleProtection($true,$false)
 foreach ($account in @($sid,(New-Object Security.Principal.SecurityIdentifier('S-1-5-18')))) {
  $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($account,'FullControl','ContainerInherit,ObjectInherit','None','Allow')))
 }
 Set-Acl -LiteralPath $r.path -AclObject $acl
}
$acl=Get-Acl -LiteralPath $r.path
if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid.Value -or !$acl.AreAccessRulesProtected) { throw 'Profile owner changed' }
foreach ($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) {
 if ($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid.Value,'S-1-5-18')) { throw 'Profile must be private' }
}
[Console]::Write('private')
`;
    return execFileSync(path.win32.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
      ['-NoLogo','-NoProfile','-NonInteractive','-Command',script], { encoding:'utf8',input:JSON.stringify({path:profile,created}),timeout:10000,maxBuffer:1024,windowsHide:true }).trim() === 'private';
  } catch { return false; }
}
