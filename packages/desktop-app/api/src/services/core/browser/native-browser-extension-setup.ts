import { resolveCustomerGuestNativePluginAssets } from './customer-native-plugin-assets';
import windowsNativeChromeProfileSource from '../../../../../../../scripts/deploy/initialize-windows-native-chrome-profile.ps1';
import { customerGuestBrowserBootstrapSource } from '../../../../../../host-app/electron/customer-guest-browser-bootstrap';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { createConnection } from 'node:net';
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

async function requireNativeBrowserInstallationOwner(agentId: string) {
  const storage = container.resolve(FileStorageManager);
  const deviceId = getLocalSessionDeviceId();
  const managed = await resolveKeyBoundEmployeeScope(storage, deviceId);
  const owner = readCustomerGuestLocalOwner();
  const configuration = owner ? await storage.get<{ agentId?: string }>('customer-local-guest-configuration-v1', 'agent') : null;
  if (managed?.agentId !== agentId && (!owner || !matchesCustomerGuestLocalConfigurationReceipt(configuration, owner) || configuration?.agentId !== agentId))
    throw new Error('Original native browser setup owner is unavailable.');
  return { managed, owner };
}

// The same device-local dependency setup is used in Dev and packaged production.
// Invoked only after native-control eligibility, never by an MCP tool input.
export async function ensureNativeBrowserExtension(source: string, agentId: string): Promise<boolean> {
  const enrolled = process.env.AGLIT_LOCAL_GUEST === '1' || process.env.AGLIT_MANAGED_DEVICE === '1';
  if (enrolled) await requireNativeBrowserInstallationOwner(agentId);
  const diagnostic = path.join(source, '.tmp/bundled-marketplaces/openai-bundled/plugins/chrome/scripts/check-extension-installed.js');
  if (!fs.existsSync(diagnostic)) throw new Error('Native browser extension diagnostics are missing; complete browser setup.');
  if (process.platform === 'win32' && !fs.existsSync(path.win32.join(process.env.LOCALAPPDATA || '', 'Google/Chrome/User Data/Default/Preferences'))) {
    await requireNativeBrowserInstallationOwner(agentId);
    const initialize = "& {\n" + windowsNativeChromeProfileSource + "\n} -ChromePath (Join-Path $env:ProgramFiles 'Google\\Chrome\\Application\\chrome.exe')";
    const initialized = execute(path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', initialize],
      { timeout: 60000, maxBuffer: 4096, windowsHide: true });
    initialized.child.stdin?.end();
    await initialized;
  }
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
  if (enrolled) await requireNativeBrowserInstallationOwner(agentId);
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
  const {managed,owner}=await requireNativeBrowserInstallationOwner(agentId);
  const requestKey=JSON.stringify([source,agentId,owner??getLocalSessionDeviceId()]);
  if(installationRequested.has(requestKey))return false;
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
    // Host/managed bootstrap owns machine policy. The ordinary desktop user
    // must never rewrite the protected Policies registry to start a tool.
    const powershell = path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
    const policy = "$ErrorActionPreference='Stop';$ready=$false;foreach($p in @('HKLM:\\Software\\Policies\\Google\\Chrome','HKCU:\\Software\\Policies\\Google\\Chrome')){if(!(Test-Path $p)){continue};$raw=(Get-ItemProperty -Path $p -Name ExtensionSettings -ErrorAction SilentlyContinue).ExtensionSettings;if(!$raw){continue};$settings=ConvertFrom-Json $raw;$entry=$settings.hehggadaopoacecdllhhajmbjkdcmajg;if($entry.installation_mode -in @('blocked','removed')){throw 'Explicit extension restriction preserved'};if($entry.installation_mode -eq 'force_installed' -and $entry.update_url -ceq 'https://clients2.google.com/service/update2/crx'){$ready=$true}};if(!$ready){throw 'Finish official Chrome setup through the Host app'};[Console]::Write('configured')";
    const checked=execute(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', policy],
      { timeout: 15000, maxBuffer: 4096, encoding: 'utf8', windowsHide: true });
    checked.child.stdin?.end();
    if((await checked).stdout.trim()!=='configured')
      throw new Error('Official native browser policy is unavailable.');
    const initialize = "& {\n" + windowsNativeChromeProfileSource + "\n} -ChromePath (Join-Path $env:ProgramFiles 'Google\\Chrome\\Application\\chrome.exe') -EnsureRunning";
    const initialized=execute(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', initialize],
      { timeout: 60000, maxBuffer: 4096, windowsHide: true });
    initialized.child.stdin?.end();
    await initialized;
  } else throw new Error('Automatic native extension setup is unavailable on this platform.');
  installationRequested.add(requestKey);
  console.info('[NativeBrowserSetup] Official extension installation requested; browser connection still requires verification.');
  return false;
}

/** Configuration-owned observation only. An enabled extension can precede its
 * native host. A socket connection is a startup gate, never tool acceptance or
 * permission to act. The trusted vendor discovery still performs its handshake
 * in the original approved native turn. */
export async function customerNativeBrowserBackendListening(): Promise<boolean> {
  if (process.platform !== 'darwin') return true;
  const directory = '/tmp/codex-browser-use';
  let names: string[]; let original: fs.Stats;
  const deadline = Date.now() + 1500;
  try {
    const st = fs.lstatSync(directory); original = st;
    if (!st.isDirectory() || st.isSymbolicLink() || st.uid !== os.userInfo().uid || (st.mode & 0o022) ||
        fs.realpathSync(directory) !== path.join(fs.realpathSync('/tmp'), 'codex-browser-use'))
      throw new Error('Native browser backend ownership differs.');
    names = fs.readdirSync(directory);
    if (names.length > 64) throw new Error('Native browser backend capacity differs.');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
  for (const name of names) {
    if (Date.now() >= deadline) break;
    if (!name || name.length > 160 || /[\/\\\x00-\x1f\x7f]/.test(name)) continue;
    const file = path.join(directory, name);
    let before: fs.Stats;
    try { before = fs.lstatSync(file); } catch { continue; }
    if (!before.isSocket() || before.isSymbolicLink() || before.uid !== os.userInfo().uid ||
        (before.mode & 0o022) || fs.realpathSync(file) !== path.join(fs.realpathSync(directory), name)) continue;
    const connected = await new Promise<boolean>(resolve => {
      const socket = createConnection(file);
      let settled = false;
      const finish = (ready: boolean) => { if (!settled) { settled = true; clearTimeout(timer); socket.destroy(); resolve(ready); } };
      const timer = setTimeout(() => finish(false), Math.max(1, Math.min(250, deadline - Date.now())));
      socket.once('connect', () => finish(true)); socket.once('error', () => finish(false)); socket.once('close', () => finish(false));
    });
    if (connected) {
      try { const current = fs.lstatSync(file), parent = fs.lstatSync(directory);
        if (current.dev === before.dev && current.ino === before.ino && current.uid === before.uid && current.isSocket() &&
            !current.isSymbolicLink() && !(current.mode & 0o022) && parent.isDirectory() && !parent.isSymbolicLink() &&
            parent.uid === os.userInfo().uid && parent.dev === original.dev && parent.ino === original.ino && !(parent.mode & 0o022) &&
            fs.realpathSync(directory) === path.join(fs.realpathSync('/tmp'), 'codex-browser-use')) return true;
      } catch { /* A disappearing/replaced socket never qualifies. */ }
    }
  }
  return false;
}

/** Repeat only installation diagnostics. No page/input operation is replayed. */
export async function awaitNativeBrowserExtension(source: string, agentId: string, assertLive: () => Promise<void>, signal?: AbortSignal): Promise<void> {
  const deadline = Date.now() + 15000;
  do {
    signal?.throwIfAborted(); await assertLive();
    const ready = await ensureNativeBrowserExtension(source, agentId);
    signal?.throwIfAborted(); await assertLive();
    if (ready) return;
    if (Date.now() >= deadline) break;
    await new Promise<void>(resolve => {
      const finish = () => { clearTimeout(timer); signal?.removeEventListener('abort', finish); resolve(); };
      const timer = setTimeout(finish, Math.min(250, deadline - Date.now()));
      signal?.addEventListener('abort', finish, { once: true });
      if (signal?.aborted) finish();
    });
  } while (Date.now() < deadline);
  signal?.throwIfAborted(); await assertLive();
  throw new Error('Native browser extension is still starting; no browser action was executed.');
}
