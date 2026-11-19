import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { browserExtensionRuntime } from '../api/src/utils/browser-extension-runtime';
import { PathManager } from '../api/src/utils/path-manager';

const execute = promisify(execFile);
export const aglitBrowserExtensionStoreUrl = 'https://chromewebstore.google.com/detail/aglit-ai/bbobmchijgohbkajmidhccpdgmdfinno';
const storeExtensionId = 'bbobmchijgohbkajmidhccpdgmdfinno';
export const chromeProfileAccessSettingsUrl = 'x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders';
const browserProfileAccessErrorCode = 'BROWSER_PROFILE_ACCESS_DENIED';
function browserProfileAccessDenied(error: unknown): boolean {
  return process.platform === 'darwin' && typeof error === 'object' && error !== null &&
    'code' in error && error.code === browserProfileAccessErrorCode;
}

export type ComputerUseBrowserStatus = {
  installed: boolean; enabled: boolean; connected: boolean; detectionAvailable?: boolean;
  extensionId: string; version?: string; storeUrl?: string;
  errorCode?: typeof browserProfileAccessErrorCode;
  permissionRequired?: 'chrome-profile-access';
  permissionSettingsUrl?: typeof chromeProfileAccessSettingsUrl;
};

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
    const extension = await inspectBrowserOffMainThread(resources, userData);
    let connected = false;
    if (extension.enabled) {
      try {
        await host.resolveConnection(userData);
        connected = true;
      } catch (error) {
        if (browserProfileAccessDenied(error)) throw error;
        // Chrome may have loaded the extension without starting its native host.
      }
    }
    return { installed: extension.installed, enabled: extension.enabled, connected,
      extensionId: extension.id, version: extension.version, storeUrl: process.env.AGLIT_DESKTOP_ENVIRONMENT ? undefined : aglitBrowserExtensionStoreUrl };
  } catch (error) {
    const permission: Pick<ComputerUseBrowserStatus, 'errorCode' | 'permissionRequired' | 'permissionSettingsUrl'> = browserProfileAccessDenied(error) ? {
      errorCode: browserProfileAccessErrorCode,
      permissionRequired: 'chrome-profile-access' as const,
      permissionSettingsUrl: chromeProfileAccessSettingsUrl,
    } : {};
    return { installed: false, enabled: false, connected: false, detectionAvailable: false, ...permission, extensionId: process.env.AGLIT_DESKTOP_ENVIRONMENT ? '' : storeExtensionId,
      storeUrl: process.env.AGLIT_DESKTOP_ENVIRONMENT ? undefined : aglitBrowserExtensionStoreUrl };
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
  const userData = PathManager.getUserDataPath();
  const prepared = prepare(resources, userData, scoped);
  host.register(userData, undefined, browserHostNodeExecutable());
  if (process.platform === 'darwin') {
    if (!fs.existsSync('/Applications/Google Chrome.app')) throw new Error('Install Google Chrome before browser setup.');
    await execute('/usr/bin/open', ['-a', '/Applications/Google Chrome.app', 'chrome://extensions'], { timeout: 10000 });
  }
  return { extensionId: prepared.extensionId, version: prepared.version,
    extensionPath: prepared.path, setupUrl: 'chrome://extensions', storeUrl: process.env.AGLIT_DESKTOP_ENVIRONMENT ? undefined : aglitBrowserExtensionStoreUrl };
}
