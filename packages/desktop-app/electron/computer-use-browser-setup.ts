import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { browserExtensionRuntime } from '../api/src/utils/browser-extension-runtime';
import { PathManager } from '../api/src/utils/path-manager';

const execute = promisify(execFile);
export const aglitBrowserExtensionStoreUrl = 'https://chromewebstore.google.com/detail/aglit-ai/bbobmchijgohbkajmidhccpdgmdfinno';
const storeExtensionId = 'bbobmchijgohbkajmidhccpdgmdfinno';
export const chromeProfileAccessSettingsUrl = 'x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders';
const browserProfileAccessErrorCode = 'BROWSER_PROFILE_ACCESS_DENIED';

export type ComputerUseBrowserStatus = {
  installed: boolean; enabled: boolean; connected: boolean; detectionAvailable?: boolean;
  extensionId: string; version?: string; storeUrl?: string;
  errorCode?: typeof browserProfileAccessErrorCode;
  permissionRequired?: 'chrome-profile-access';
  permissionSettingsUrl?: typeof chromeProfileAccessSettingsUrl;
  /** Dev/Staging: outcome of refreshing the managed unpacked extension after a runtime update. */
  managedExtension?: ManagedExtensionRefresh;
};

export type ManagedExtensionRefresh = {
  state: 'current' | 'reloaded' | 'reload-pending' | 'stale-copy' | 'skipped' | 'failed';
  checkedAt: string; bundledVersion?: string; managedVersion?: string; liveVersion?: string;
  extensionPath?: string; message?: string;
};
let managedRefresh: ManagedExtensionRefresh | undefined;

type BrowserInspection = ReturnType<ReturnType<typeof browserExtensionRuntime>['host']['inspect']>;
let pendingBrowserInspection: Promise<BrowserInspection> | undefined;

function inspectBrowserOffMainThread(resources: string, userData: string): Promise<BrowserInspection> {
  if (!pendingBrowserInspection) {
    // Copied extensions can live in protected or stalled folders. Preserve the
    // complete verification, but keep its filesystem reads off Electron's main thread.
    pendingBrowserInspection = execute(PathManager.getNodeExecutablePath(), [
      '-e',
      'const host=require(process.argv[1]);try{process.stdout.write(JSON.stringify(host.inspect(process.argv[2])))}catch(error){if(error.code!=="BROWSER_PROFILE_ACCESS_DENIED")throw error;process.stdout.write(JSON.stringify({errorCode:error.code}))}',
      path.join(resources, 'browser-host.cjs'),
      userData,
    ], {
      timeout: 2000,
      killSignal: 'SIGKILL',
      maxBuffer: 65536,
      windowsHide: true,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    }).then(({ stdout }) => {
      const inspection = JSON.parse(stdout) as BrowserInspection & { errorCode?: unknown };
      if (inspection.errorCode === browserProfileAccessErrorCode)
        throw Object.assign(new Error('macOS blocked access to the original Chrome profile.'), { code: browserProfileAccessErrorCode });
      return inspection;
    })
      .finally(() => { pendingBrowserInspection = undefined; });
  }
  return pendingBrowserInspection;
}

/** One inspector for setup, native readiness and the actual bundled identity. */
export async function getComputerUseBrowserStatus(): Promise<ComputerUseBrowserStatus> {
  try {
    const { host, resources } = browserExtensionRuntime();
    const userData = PathManager.getUserDataPath();
    const storeUrl = process.env.AGLIT_DESKTOP_ENVIRONMENT ? undefined : aglitBrowserExtensionStoreUrl;
    // A live native connection proves Chrome launched our host for a registered
    // extension; it needs no Chrome profile read (and so no macOS consent).
    try {
      const connection = await host.resolveConnection(userData);
      return { installed: true, enabled: true, connected: true, extensionId: connection.extensionId, storeUrl, managedExtension: managedRefresh };
    } catch { /* Not connected: fall through to install guidance. */ }
    try {
      const extension = await inspectBrowserOffMainThread(resources, userData);
      return { installed: extension.installed, enabled: extension.enabled, connected: false,
        extensionId: extension.id, version: extension.version, storeUrl, managedExtension: managedRefresh };
    } catch (error) {
      if ((error as { code?: unknown }).code !== browserProfileAccessErrorCode) throw error;
      // The connection itself needs no consent, but install detection and registration
      // read Chrome's profile. Report the exact macOS consent; only a person grants it.
      return { installed: false, enabled: false, connected: false, detectionAvailable: false,
        extensionId: process.env.AGLIT_DESKTOP_ENVIRONMENT ? '' : storeExtensionId, storeUrl,
        errorCode: browserProfileAccessErrorCode, permissionRequired: 'chrome-profile-access',
        permissionSettingsUrl: chromeProfileAccessSettingsUrl, managedExtension: managedRefresh };
    }
  } catch {
    return { installed: false, enabled: false, connected: false, detectionAvailable: false, extensionId: process.env.AGLIT_DESKTOP_ENVIRONMENT ? '' : storeExtensionId,
      storeUrl: process.env.AGLIT_DESKTOP_ENVIRONMENT ? undefined : aglitBrowserExtensionStoreUrl, managedExtension: managedRefresh };
  }
}

const versionParts = (version: string) => version.split('.').map(part => Number(part));
function versionNewer(left: string, right: string): boolean {
  const a = versionParts(left), b = versionParts(right);
  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    if ((a[index] || 0) !== (b[index] || 0)) return (a[index] || 0) > (b[index] || 0);
  }
  return false;
}

/** Ask the live extension, through its native bridge, which build Chrome is running. */
async function liveExtension(): Promise<{ extensionId: string; version: string; browserPid?: number } | undefined> {
  const { host } = browserExtensionRuntime();
  let connection: Awaited<ReturnType<typeof host.resolveConnection>>;
  try { connection = await host.resolveConnection(PathManager.getUserDataPath()); } catch { return undefined; }
  const { OpenBrowserUseClient } = await import('open-browser-use-sdk');
  const session = 'managed-extension-refresh-' + randomUUID();
  const client = new OpenBrowserUseClient({ socketPath: connection.socketPath, sessionId: session, turnId: session, timeoutMs: 5000 });
  try {
    await client.request('aglit.authenticate', { token: connection.token });
    const info = await client.request('getInfo') as { version?: unknown; metadata?: { extensionId?: unknown } } | undefined;
    if (typeof info?.version !== 'string' || info.metadata?.extensionId !== connection.extensionId) return undefined;
    return { extensionId: connection.extensionId, version: info.version, browserPid: connection.browser.pid };
  } finally { client.close(); }
}

async function runningChromeBundle(browserPid: number | undefined): Promise<string> {
  const { host } = browserExtensionRuntime();
  if (Number.isSafeInteger(browserPid) && Number(browserPid) > 0) {
    // resolveConnection already verified this pid as the signed Chrome; open the page in that install.
    const { stdout } = await execute('/bin/ps', ['-p', String(browserPid), '-o', 'comm='], { timeout: 1500 });
    const bundle = stdout.trim().replace(/\/Contents\/MacOS\/Google Chrome$/, '');
    if (bundle.endsWith('/Google Chrome.app')) return bundle;
  }
  return host.resolveMacChromeBundle();
}

/**
 * Dev/Staging runtime update: bring the managed unpacked extension up to the bundled
 * build and have Chrome reload it through the extension's private updater page.
 * Never creates a first install, never downgrades a newer Pipeline-installed build,
 * and never touches Chrome's profile or any macOS consent.
 */
export async function refreshManagedComputerUseExtension(): Promise<ManagedExtensionRefresh> {
  const finish = (result: Omit<ManagedExtensionRefresh, 'checkedAt'>) =>
    (managedRefresh = { ...result, checkedAt: new Date().toISOString() });
  try {
    if (!process.env.AGLIT_DESKTOP_ENVIRONMENT)
      return finish({ state: 'skipped', message: 'Production installs the Chrome Web Store extension.' });
    const { resources, prepare, scoped } = browserExtensionRuntime();
    const userData = PathManager.getUserDataPath();
    const managedRoot = path.join(userData, 'deploy', 'chrome-extension-managed');
    const metadataPath = path.join(managedRoot, 'metadata.json');
    const extensionPath = path.join(managedRoot, 'unpacked');
    if (!fs.existsSync(metadataPath))
      return finish({ state: 'skipped', message: 'No managed extension yet. Run aglit browser setup once on this device.' });
    const bundledVersion = String(JSON.parse(fs.readFileSync(path.join(resources, 'manifest.json'), 'utf8')).version);
    let managedVersion = String(JSON.parse(fs.readFileSync(metadataPath, 'utf8')).version);
    if (versionNewer(bundledVersion, managedVersion)) managedVersion = prepare(resources, userData, scoped).version;
    const versions = { bundledVersion, managedVersion, extensionPath };
    const live = await liveExtension().catch(() => undefined);
    // Chrome reads an unpacked extension from disk when it next starts it.
    if (!live) return finish({ ...versions, state: 'reload-pending',
      message: 'Chrome is not connected; it loads the managed copy when the Aglit extension next starts.' });
    if (!versionNewer(managedVersion, live.version)) return finish({ ...versions, liveVersion: live.version, state: 'current' });
    if (process.platform !== 'darwin') return finish({ ...versions, liveVersion: live.version, state: 'reload-pending',
      message: 'The Chrome extension Pipeline reloads the managed copy on Windows agents.' });
    // Same updater page the Staging extension Pipeline opens; it reloads only a
    // development install whose files on disk are newer, then closes its tab.
    const page = `chrome-extension://${live.extensionId}/managed-update.html?id=${live.extensionId}&version=${encodeURIComponent(managedVersion)}`;
    await execute('/usr/bin/open', ['-a', await runningChromeBundle(live.browserPid), page], { timeout: 10000 });
    let current = live.version;
    for (const deadline = Date.now() + 90_000; Date.now() < deadline;) {
      await new Promise(resolve => setTimeout(resolve, 3000));
      const reloaded = await liveExtension().catch(() => undefined);
      if (reloaded) current = reloaded.version;
      if (current === managedVersion) return finish({ ...versions, liveVersion: current, state: 'reloaded' });
    }
    return finish({ ...versions, liveVersion: current, state: 'stale-copy',
      message: `Chrome is still running ${current}. If it loaded Aglit from another folder, load ${extensionPath} once in chrome://extensions (Developer mode → Load unpacked).` });
  } catch (error) {
    return finish({ state: 'failed', message: error instanceof Error ? error.message : String(error) });
  }
}

// Native messaging outlives the main app. Use its independent bundled Node so
// an existing Chrome port does not keep the main executable alive during updates.
function browserHostNodeExecutable(): string {
  if (PathManager.isDevMode()) return PathManager.getNodeExecutablePath();
  const resources = PathManager.getCanonicalDesktopResourceRoot();
  if (!resources || !process.resourcesPath ||
      fs.realpathSync(resources) !== fs.realpathSync(process.resourcesPath))
    throw new Error('Original native browser runtime resources are unavailable.');
  const node = path.join(resources, 'app.asar.unpacked', 'dist-electron', 'runtime',
    process.platform === 'win32' ? 'node.exe' : 'node');
  const stat = fs.lstatSync(node);
  if (!stat.isFile() || stat.isSymbolicLink() || fs.realpathSync(node) !== node)
    throw new Error('Original bundled browser Node runtime is unavailable.');
  return node;
}

/** Keep an existing host on the current generation without changing browser setup. */
export function refreshComputerUseBrowserRegistration() {
  const { host } = browserExtensionRuntime();
  return host.refreshExistingRegistration(PathManager.getUserDataPath(), browserHostNodeExecutable());
}

export async function setupComputerUseBrowser() {
  const { resources, host, prepare, scoped } = browserExtensionRuntime();
  if (!path.isAbsolute(resources) || !fs.existsSync(path.join(resources, 'manifest.json')))
    throw new Error('The bundled Aglit AI extension is unavailable.');
  const chromeBundle = process.platform === 'darwin' ? host.resolveMacChromeBundle() : undefined;
  const userData = PathManager.getUserDataPath();
  const prepared = prepare(resources, userData, scoped);
  host.register(userData, undefined, browserHostNodeExecutable());
  if (chromeBundle) {
    await execute('/usr/bin/open', ['-a', chromeBundle, 'chrome://extensions'], { timeout: 10000 });
  }
  return { extensionId: prepared.extensionId, version: prepared.version,
    extensionPath: prepared.path, setupUrl: 'chrome://extensions', storeUrl: process.env.AGLIT_DESKTOP_ENVIRONMENT ? undefined : aglitBrowserExtensionStoreUrl };
}
