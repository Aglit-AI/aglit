import { resolveCustomerGuestNativePluginAssets } from './customer-native-plugin-assets';
import { customerGuestBrowserBootstrapSource } from '../../../../../../host-app/electron/customer-guest-browser-bootstrap';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { container } from 'tsyringe';
import { PathManager } from '../../../utils/path-manager';
import { FileStorageManager } from '../file-storage-manager';
import { getLocalSessionDeviceId } from '../../chat/session-config-utils';
import { resolveKeyBoundEmployeeScope } from '../../devices/employee-device-scope';
import { readCustomerGuestLocalOwner, matchesCustomerGuestLocalConfigurationReceipt } from '../../user/customer-guest-local-owner';

const execute = promisify(execFile);

const EXTENSION = 'hehggadaopoacecdllhhajmbjkdcmajg';
const UPDATE_URL = 'https://clients2.google.com/service/update2/crx';
// A generation requests installation once; subsequent readiness reads only
// inspect the official diagnostic and never rewrite explicit disabled settings.
const installationRequested = new Set<string>();
export class NativeBrowserExtensionDisabledError extends Error {
  constructor() { super('Existing native browser extension is disabled; its setting was preserved.'); }
}

/** Active guest startup, shared by local Dev and installed production. Physical
 * host windows without this runtime's enrolled guest owner do no installation. */
export async function ensureConfiguredNativeBrowserExtension(expectedAgentId?: string): Promise<boolean> {
  const storage = container.resolve(FileStorageManager);
  const managed = await resolveKeyBoundEmployeeScope(storage, getLocalSessionDeviceId());
  const owner = readCustomerGuestLocalOwner();
  const configuration = owner ? await storage.get<{ agentId?: string }>('customer-local-guest-configuration-v1', 'agent') : null;
  const agentId = managed?.agentId ?? (owner && matchesCustomerGuestLocalConfigurationReceipt(configuration, owner) ? configuration?.agentId : undefined);
  if (!agentId || expectedAgentId !== undefined && agentId !== expectedAgentId) return false;
  const source = [owner ? resolveCustomerGuestNativePluginAssets() : undefined, PathManager.getCodexConfigDir(), path.join(os.userInfo().homedir, '.codex')]
    .find((candidate): candidate is string => typeof candidate === 'string' && fs.existsSync(path.join(candidate, '.tmp/bundled-marketplaces/openai-bundled/plugins/chrome/scripts/check-extension-installed.js')));
  if (!source) throw new Error('Native browser installation assets are not provisioned.');
  return ensureNativeBrowserExtension(source, agentId);
}

// The same device-local dependency setup is used in Dev and packaged production.
// Invoked only after native-control eligibility, never by an MCP tool input.
export async function ensureNativeBrowserExtension(source: string, agentId: string): Promise<boolean> {
  const diagnostic = path.join(source, '.tmp/bundled-marketplaces/openai-bundled/plugins/chrome/scripts/check-extension-installed.js');
  if (!fs.existsSync(diagnostic)) throw new Error('Native browser extension diagnostics are missing; complete browser setup.');
  let status: { browserFamily?: string; extensionId?: string; installed?: boolean; enabled?: boolean; selectedProfileDirectory?: string;
    profiles?: { profileDirectory?: string; extensionId?: string; installed?: boolean; registered?: boolean; enabled?: boolean; disabled?: boolean }[] };
  try {
    const inspection = execute(PathManager.getNodeExecutablePath(), [diagnostic, '--browser', 'chrome', '--json'],
      { encoding: 'utf8', timeout: 10000, maxBuffer: 65536, windowsHide: true,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
    inspection.child.stdin?.end();
    const { stdout } = await inspection;
    status = JSON.parse(stdout);
  } catch (error) {
    const failure = error as { code?: number | string; stdout?: string | Buffer };
    if (![1, 2].includes(typeof failure.code === 'number' ? failure.code : -1) || !failure.stdout) throw new Error('Native browser extension inspection failed.');
    status = JSON.parse(String(failure.stdout));
  }
  if (status.browserFamily !== 'chrome' || status.extensionId !== EXTENSION ||
      typeof status.installed !== 'boolean' || typeof status.enabled !== 'boolean' || status.enabled && !status.installed)
    throw new Error('Native browser extension diagnostic identity differs.');
  if (status.installed) {
    if (status.enabled) return true;
    const profiles = Array.isArray(status.profiles) ? status.profiles.filter(profile =>
      profile.profileDirectory === status.selectedProfileDirectory && profile.extensionId === EXTENSION) : [];
    const selected = profiles.length === 1 ? profiles[0] : undefined;
    if (!selected || selected.installed !== true || selected.enabled !== false ||
        typeof selected.registered !== 'boolean' || typeof selected.disabled !== 'boolean')
      throw new Error('Native browser extension diagnostic identity differs.');
    if (selected.disabled) throw new NativeBrowserExtensionDisabledError();
    // Store files can precede Chrome's normal preference registration. Preserve
    // that pending state, while an actual disable is a closed recovery error.
    if (!selected.registered) return false;
    throw new Error('Native browser extension diagnostic identity differs.');
  }
  const storage = container.resolve(FileStorageManager);
  const deviceId = getLocalSessionDeviceId();
  const managed = await resolveKeyBoundEmployeeScope(storage, deviceId);
  const owner = readCustomerGuestLocalOwner();
  const configuration = owner ? await storage.get<{ agentId?: string }>('customer-local-guest-configuration-v1', 'agent') : null;
  if (managed?.agentId !== agentId && (!owner || !matchesCustomerGuestLocalConfigurationReceipt(configuration, owner) || configuration?.agentId !== agentId))
    throw new Error('Original native browser setup owner is unavailable.');
  const requestKey = JSON.stringify([source, agentId, owner ?? deviceId]);
  if (installationRequested.has(requestKey)) return false;
  if (process.platform === 'darwin' && managed) {
    const script = `import os,pwd,sys,json,plistlib,tempfile,subprocess
uid=int(sys.argv[1]); user=pwd.getpwuid(uid).pw_name
if uid<=0: raise RuntimeError('Original desktop user required')
changed=False
for target in ['/Library/Managed Preferences/com.google.Chrome.plist','/Library/Managed Preferences/'+user+'/com.google.Chrome.plist']:
 if os.path.islink(target) or os.path.islink(os.path.dirname(target)): raise RuntimeError('Canonical Chrome policy required')
 data={}
 original=None
 if os.path.exists(target):
  with open(target,'rb') as f: original=f.read(); data=plistlib.loads(original)
 if not isinstance(data,dict): raise RuntimeError('Existing Chrome policy preserved')
 settings=data.setdefault('ExtensionSettings',{})
 if not isinstance(settings,dict): raise RuntimeError('Existing Chrome policy preserved')
 current=settings.get('${EXTENSION}',{})
 if not isinstance(current,dict) or current.get('installation_mode') in ['blocked','removed']: raise RuntimeError('Explicit extension restriction preserved')
 if settings.get('*',{}).get('installation_mode')=='blocked' and not current: raise RuntimeError('Explicit extension restriction preserved')
 before=plistlib.dumps(data,sort_keys=True)
 current.update(installation_mode='force_installed',update_url='${UPDATE_URL}'); settings['${EXTENSION}']=current
 after=plistlib.dumps(data,sort_keys=True)
 if before==after: continue
 os.makedirs(os.path.dirname(target),exist_ok=True)
 fd,tmp=tempfile.mkstemp(prefix='.aglit-native-browser-',dir=os.path.dirname(target))
 try:
  with os.fdopen(fd,'wb') as f: f.write(after)
  os.chmod(tmp,0o644);os.chown(tmp,0,0)
  latest=None
  if os.path.exists(target):
   with open(target,'rb') as f: latest=f.read()
  if latest!=original: raise RuntimeError('Concurrent Chrome policy change preserved')
  os.replace(tmp,target)
 finally:
  if os.path.exists(tmp): os.unlink(tmp)
 changed=True
if changed:
 for account in [user,'root']: subprocess.run(['/usr/bin/killall','-u',account,'cfprefsd'],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=5)
print(json.dumps({'installationRequested':True,'changed':changed}))`;
    const policy = execute('/usr/bin/sudo', ['-n', '/usr/bin/python3', '-c', script, String(os.userInfo().uid)],
      { timeout: 25000, maxBuffer: 4096 });
    policy.child.stdin?.end();
    await policy;
  } else if (process.platform === 'darwin') {
    // The enrolled customer VM uses the same automatic bootstrap as Host setup.
    // No browser-profile edits or manual extension installation handoff.
    const chrome = [path.join(os.userInfo().homedir, 'Applications/Google Chrome.app'), '/Applications/Google Chrome.app']
      .find(candidate => fs.existsSync(candidate));
    if (!chrome) throw new Error('Guest Chrome installation is unavailable.');
    const bootstrap = execute(PathManager.getNodeExecutablePath(), ['-e', customerGuestBrowserBootstrapSource +
      '\nprepareCustomerGuestBrowser(' + JSON.stringify(chrome) + ');'],
      { maxBuffer: 4096, windowsHide: true });
    bootstrap.child.stdin?.end();
    await bootstrap;
  } else if (process.platform === 'win32' && (managed || owner)) {
    const script = `$ErrorActionPreference='Stop';$p='HKCU:\\Software\\Policies\\Google\\Chrome';$s=@{};if(Test-Path $p){$v=(Get-ItemProperty -Path $p -Name ExtensionSettings -ErrorAction SilentlyContinue).ExtensionSettings;if($v){$o=ConvertFrom-Json $v;foreach($k in $o.PSObject.Properties){$s[$k.Name]=$k.Value}}};$r=$s['${EXTENSION}'];if($r -and $r.installation_mode -in @('blocked','removed')){throw 'Explicit extension restriction preserved'};if(!$r -and $s['*'].installation_mode -eq 'blocked'){throw 'Explicit extension restriction preserved'};if(!$r){$r=[pscustomobject]@{}};Add-Member -InputObject $r -NotePropertyName installation_mode -NotePropertyValue force_installed -Force;Add-Member -InputObject $r -NotePropertyName update_url -NotePropertyValue '${UPDATE_URL}' -Force;$s['${EXTENSION}']=$r;New-Item -Path $p -Force|Out-Null;Set-ItemProperty -Path $p -Name ExtensionSettings -Type String -Value ($s|ConvertTo-Json -Depth 20 -Compress)`;
    const policy = execute(path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], { timeout: 15000, maxBuffer: 4096, windowsHide: true });
    policy.child.stdin?.end();
    await policy;
  } else throw new Error('Automatic native extension setup is unavailable on this platform.');
  installationRequested.add(requestKey);
  console.info('[NativeBrowserSetup] Official extension installation requested; browser connection still requires verification.');
  return false;
}
