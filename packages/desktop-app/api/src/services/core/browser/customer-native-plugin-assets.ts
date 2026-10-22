import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { readCustomerGuestLocalOwner } from '../../user/customer-guest-local-owner';

const windowsPublicAssetOwner = String.raw`
$ErrorActionPreference='Stop'
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$profile=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Aglit Customer Guest\profile'
$root=Join-Path $profile 'codex-home\.codex'
$catalog=Join-Path $root '.tmp\bundled-marketplaces\openai-bundled'
$file=Join-Path $catalog '.agents\plugins\marketplace.json'
$items=@((Split-Path -Parent $profile),$profile,(Join-Path $profile 'codex-home'),$root,(Join-Path $root '.tmp'),(Join-Path $root '.tmp\bundled-marketplaces'),$catalog,(Join-Path $catalog '.agents'),(Join-Path $catalog '.agents\plugins'),$file)
foreach($p in $items){
 $item=Get-Item -LiteralPath $p -Force
 if(($p -eq $file -and $item.PSIsContainer) -or ($p -ne $file -and !$item.PSIsContainer) -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Canonical guest plugin assets required'}
 $acl=Get-Acl -LiteralPath $p
 if($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid){throw 'Guest-owned plugin assets required'}
 foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){
  if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid,'S-1-5-18')){throw 'Private guest plugin assets required'}
 }
}
if($env:AGLIT_USER_DATA_PATH -ine $profile){throw 'Native customer profile composition changed'}
[pscustomobject]@{sid=$sid;root=$root;profile=$profile}|ConvertTo-Json -Compress
`;

/** Public assets only. Never feed this home into account discovery, auth/config or skill seeding. */
export function resolveCustomerGuestNativePluginAssets(): string | undefined {
  if (process.env.AGLIT_LOCAL_GUEST !== '1') return undefined;
  const owner = readCustomerGuestLocalOwner();
  if (!owner) throw new Error('Fresh native guest ownership required for plugin assets');
  if (process.env.AGLIT_MANAGED_DEVICE === '1' || process.env.AGLIT_MANAGED_RUNTIME === '1' ||
      process.env.AGLIT_MANAGED_DEVICE_ID) throw new Error('Customer plugin assets cannot use managed device scope');
  const kernelHome = os.userInfo().homedir;
  if (path.resolve(kernelHome).toLowerCase() !== path.resolve(os.homedir()).toLowerCase())
    throw new Error('Native guest home differs from kernel user profile');
  let profile: string;
  let root: string;
  if (owner.kind === 'customer-local-guest-owner-v1') {
    profile = path.join(kernelHome, 'Library/Application Support/Aglit Customer Guest/profile');
    // Electron UI caches are isolated per generation. Only the shared native
    // storage profile owns these assets; the UI cache path grants no authority.
    if (process.env.AGLIT_USER_DATA_PATH !== profile)
      throw new Error('Native customer profile composition changed');
    root = path.join(profile, 'codex-home/.codex');
    const marketplace = path.join(root, '.tmp/bundled-marketplaces/openai-bundled');
    if (!fs.existsSync(marketplace)) return undefined;
    for (const directory of [path.dirname(profile), profile, path.join(profile, 'codex-home'), root, path.join(root, '.tmp'), path.join(root, '.tmp/bundled-marketplaces'), marketplace, path.join(marketplace, '.agents'), path.join(marketplace, '.agents/plugins')]) {
      const st = fs.lstatSync(directory);
      if (!st.isDirectory() || st.isSymbolicLink() || st.uid !== owner.guestUid || (st.mode & 0o077) ||
          fs.realpathSync(directory) !== directory) throw new Error('Canonical guest-owned public plugin assets required');
    }
  } else {
    const systemRoot = process.env.SystemRoot;
    if (process.platform !== 'win32' || !systemRoot || !/^[A-Za-z]:\\[^\r\n]+$/.test(systemRoot))
      throw new Error('Native Windows guest plugin ownership unavailable');
    const facts = JSON.parse(execFileSync(path.win32.join(systemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', windowsPublicAssetOwner],
      { encoding: 'utf8', timeout: 10000, maxBuffer: 4096, windowsHide: true }).trim());
    if (!facts || Object.keys(facts).sort().join(',') !== 'profile,root,sid' || facts.sid !== owner.guestSid ||
        typeof facts.profile !== 'string' || !path.win32.isAbsolute(facts.profile) || typeof facts.root !== 'string' ||
        facts.root !== path.win32.join(facts.profile, 'codex-home', '.codex')) throw new Error('Native Windows guest plugin owner changed');
    profile = facts.profile;
    root = facts.root;
  }
  const marketplace = path.join(root, '.tmp/bundled-marketplaces/openai-bundled');
  const file = path.join(marketplace, '.agents/plugins/marketplace.json');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1 || st.size < 1 || st.size > 65536 ||
        (owner.kind === 'customer-local-guest-owner-v1' && (st.uid !== owner.guestUid || (st.mode & 0o077)))) throw new Error('Invalid public vendor plugin catalog');
    const catalog = JSON.parse(fs.readFileSync(fd, 'utf8'));
    if (catalog?.name !== 'openai-bundled' || !Array.isArray(catalog.plugins) || catalog.plugins.length > 64)
      throw new Error('Unsupported public vendor plugin catalog');
    const native = catalog.plugins.filter((entry: any) => entry?.name === 'unified-computer-use');
    if (native.length !== 1 || native[0].source?.source !== 'local' ||
        native[0].source?.path !== './plugins/unified-computer-use')
      throw new Error('Complete native Computer Use onboarding inside this VM');
  } finally { fs.closeSync(fd); }
  // The existing reviewed relay validates actual expanded MCP configuration and vendor service hash.
  // A shipped disabled placeholder still fails closed there; discovery is not native readiness.
  if (JSON.stringify(readCustomerGuestLocalOwner()) !== JSON.stringify(owner))
    throw new Error('Guest plugin ownership changed');
  return root;
}
