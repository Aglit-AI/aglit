import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { container } from 'tsyringe';
import { PathManager } from '../../../utils/path-manager';
import { FileStorageManager } from '../file-storage-manager';
import { getLocalSessionDeviceId } from '../../chat/session-config-utils';
import { resolveKeyBoundEmployeeScope } from '../../devices/employee-device-scope';
import { readCustomerGuestLocalOwner, matchesCustomerGuestLocalConfigurationReceipt } from '../../user/customer-guest-local-owner';

const EXTENSION = 'hehggadaopoacecdllhhajmbjkdcmajg';
const UPDATE_URL = 'https://clients2.google.com/service/update2/crx';

/** Active guest startup, shared by local Dev and installed production. Physical
 * host windows without this runtime's enrolled guest owner do no installation. */
export async function ensureConfiguredNativeBrowserExtension(): Promise<void> {
  const storage = container.resolve(FileStorageManager);
  const managed = await resolveKeyBoundEmployeeScope(storage, getLocalSessionDeviceId());
  const owner = readCustomerGuestLocalOwner();
  const configuration = owner ? await storage.get<{ agentId?: string }>('customer-local-guest-configuration-v1', 'agent') : null;
  const agentId = managed?.agentId ?? (owner && matchesCustomerGuestLocalConfigurationReceipt(configuration, owner) ? configuration?.agentId : undefined);
  if (!agentId) return;
  const source = [PathManager.getCodexConfigDir(), path.join(os.userInfo().homedir, '.codex')]
    .find(candidate => fs.existsSync(path.join(candidate, '.tmp/bundled-marketplaces/openai-bundled/plugins/chrome/scripts/check-extension-installed.js')));
  if (!source) throw new Error('Native browser installation assets are not provisioned.');
  await ensureNativeBrowserExtension(source, agentId);
}

// The same device-local dependency setup is used in Dev and packaged production.
// Invoked only after native-control eligibility, never by an MCP tool input.
export async function ensureNativeBrowserExtension(source: string, agentId: string): Promise<void> {
  const diagnostic = path.join(source, '.tmp/bundled-marketplaces/openai-bundled/plugins/chrome/scripts/check-extension-installed.js');
  if (!fs.existsSync(diagnostic)) throw new Error('Native browser extension diagnostics are missing; complete browser setup.');
  let status: { browserFamily?: string; extensionId?: string; installed?: boolean; enabled?: boolean };
  try {
    const text = execFileSync(PathManager.getNodeExecutablePath(), [diagnostic, '--browser', 'chrome', '--json'],
      { encoding: 'utf8', timeout: 10000, maxBuffer: 65536, windowsHide: true,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
    status = JSON.parse(text);
  } catch (error) {
    const failure = error as { status?: number; stdout?: string | Buffer };
    if (![1, 2].includes(failure.status ?? -1) || !failure.stdout) throw new Error('Native browser extension inspection failed.');
    status = JSON.parse(String(failure.stdout));
  }
  if (status.browserFamily !== 'chrome' || status.extensionId !== EXTENSION ||
      typeof status.installed !== 'boolean' || typeof status.enabled !== 'boolean')
    throw new Error('Native browser extension diagnostic identity differs.');
  if (status.installed) {
    if (!status.enabled) console.warn('[NativeBrowserSetup] Existing extension is disabled; its setting was preserved.');
    return;
  }
  const storage = container.resolve(FileStorageManager);
  const deviceId = getLocalSessionDeviceId();
  const managed = await resolveKeyBoundEmployeeScope(storage, deviceId);
  const owner = readCustomerGuestLocalOwner();
  const configuration = owner ? await storage.get<{ agentId?: string }>('customer-local-guest-configuration-v1', 'agent') : null;
  if (managed?.agentId !== agentId && (!owner || !matchesCustomerGuestLocalConfigurationReceipt(configuration, owner) || configuration?.agentId !== agentId))
    throw new Error('Original native browser setup owner is unavailable.');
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
    execFileSync('/usr/bin/sudo', ['-n', '/usr/bin/python3', '-c', script, String(os.userInfo().uid)],
      { timeout: 25000, maxBuffer: 4096, stdio: ['ignore', 'pipe', 'pipe'] });
  } else if (process.platform === 'darwin') {
    // Chrome's supported per-user Web Store install registration. Chrome retains
    // its own enable/consent step; never edit a browser profile or its signatures.
    const directory = path.join(os.userInfo().homedir, 'Library/Application Support/Google/Chrome/External Extensions');
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    if (fs.realpathSync(directory) !== directory || fs.lstatSync(directory).uid !== os.userInfo().uid)
      throw new Error('Canonical user-owned Chrome installation directory required.');
    const file = path.join(directory, `${EXTENSION}.json`);
    const bytes = JSON.stringify({ external_update_url: UPDATE_URL });
    if (fs.existsSync(file)) {
      if (fs.lstatSync(file).isSymbolicLink() || JSON.parse(fs.readFileSync(file, 'utf8')).external_update_url !== UPDATE_URL)
        throw new Error('Existing native extension install registration was preserved.');
    } else fs.writeFileSync(file, bytes, { flag: 'wx', mode: 0o600 });
  } else if (process.platform === 'win32' && managed) {
    const script = `$ErrorActionPreference='Stop';$p='HKCU:\\Software\\Policies\\Google\\Chrome';$s=@{};if(Test-Path $p){$v=(Get-ItemProperty -Path $p -Name ExtensionSettings -ErrorAction SilentlyContinue).ExtensionSettings;if($v){$o=ConvertFrom-Json $v;foreach($k in $o.PSObject.Properties){$s[$k.Name]=$k.Value}}};$r=$s['${EXTENSION}'];if($r -and $r.installation_mode -in @('blocked','removed')){throw 'Explicit extension restriction preserved'};if(!$r -and $s['*'].installation_mode -eq 'blocked'){throw 'Explicit extension restriction preserved'};if(!$r){$r=[pscustomobject]@{}};Add-Member -InputObject $r -NotePropertyName installation_mode -NotePropertyValue force_installed -Force;Add-Member -InputObject $r -NotePropertyName update_url -NotePropertyValue '${UPDATE_URL}' -Force;$s['${EXTENSION}']=$r;New-Item -Path $p -Force|Out-Null;Set-ItemProperty -Path $p -Name ExtensionSettings -Type String -Value ($s|ConvertTo-Json -Depth 20 -Compress)`;
    execFileSync(path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], { timeout: 15000, maxBuffer: 4096, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  } else throw new Error('Automatic native extension setup is unavailable on this platform.');
  console.info('[NativeBrowserSetup] Official extension installation requested; browser connection still requires verification.');
}
