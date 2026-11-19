import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { browserExtensionRuntime } from '../api/src/utils/browser-extension-runtime';
import { PathManager } from '../api/src/utils/path-manager';

const execute = promisify(execFile);
export const aglitBrowserExtensionStoreUrl = 'https://chromewebstore.google.com/detail/aglit-ai/bbobmchijgohbkajmidhccpdgmdfinno';
const storeExtensionId = 'bbobmchijgohbkajmidhccpdgmdfinno';

type BrowserInspection = ReturnType<ReturnType<typeof browserExtensionRuntime>['host']['inspect']>;
let pendingBrowserInspection: Promise<BrowserInspection> | undefined;

function inspectBrowserOffMainThread(resources: string, userData: string): Promise<BrowserInspection> {
  if (!pendingBrowserInspection) {
    // Copied extensions can live in protected or stalled folders. Preserve the
    // complete verification, but keep its filesystem reads off Electron's main thread.
    pendingBrowserInspection = execute(PathManager.getNodeExecutablePath(), [
      '-e',
      'process.stdout.write(JSON.stringify(require(process.argv[1]).inspect(process.argv[2])))',
      path.join(resources, 'browser-host.cjs'),
      userData,
    ], {
      timeout: 2000,
      killSignal: 'SIGKILL',
      maxBuffer: 65536,
      windowsHide: true,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    }).then(({ stdout }) => JSON.parse(stdout) as BrowserInspection)
      .finally(() => { pendingBrowserInspection = undefined; });
  }
  return pendingBrowserInspection;
}

/** One inspector for setup, native readiness and the actual bundled identity. */
export async function getComputerUseBrowserStatus() {
  try {
    const { host, resources } = browserExtensionRuntime();
    const userData = PathManager.getUserDataPath();
    const extension = await inspectBrowserOffMainThread(resources, userData);
    let connected = false;
    if (extension.enabled) {
      try {
        await host.resolveConnection(userData);
        connected = true;
      } catch {
        // Chrome may have loaded the extension without starting its native host.
      }
    }
    return { installed: extension.installed, enabled: extension.enabled, connected,
      extensionId: extension.id, version: extension.version, storeUrl: process.env.AGLIT_DESKTOP_ENVIRONMENT ? undefined : aglitBrowserExtensionStoreUrl };
  } catch {
    return { installed: false, enabled: false, connected: false, detectionAvailable: false, extensionId: process.env.AGLIT_DESKTOP_ENVIRONMENT ? '' : storeExtensionId,
      storeUrl: process.env.AGLIT_DESKTOP_ENVIRONMENT ? undefined : aglitBrowserExtensionStoreUrl };
  }
}

/** Keep an existing host on the current generation without changing browser setup. */
export function refreshComputerUseBrowserRegistration() {
  const { host } = browserExtensionRuntime();
  return host.refreshExistingRegistration(PathManager.getUserDataPath());
}

export async function setupComputerUseBrowser() {
  const { resources, host, prepare, scoped } = browserExtensionRuntime();
  if (!path.isAbsolute(resources) || !fs.existsSync(path.join(resources, 'manifest.json')))
    throw new Error('The bundled Aglit AI extension is unavailable.');
  const chromeBundle = process.platform === 'darwin' ? host.resolveMacChromeBundle() : undefined;
  const userData = PathManager.getUserDataPath();
  const prepared = prepare(resources, userData, scoped);
  host.register(userData);
  if (chromeBundle) {
    await execute('/usr/bin/open', ['-a', chromeBundle, 'chrome://extensions'], { timeout: 10000 });
  }
  return { extensionId: prepared.extensionId, version: prepared.version,
    extensionPath: prepared.path, setupUrl: 'chrome://extensions', storeUrl: process.env.AGLIT_DESKTOP_ENVIRONMENT ? undefined : aglitBrowserExtensionStoreUrl };
}
