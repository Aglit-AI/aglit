import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { browserExtensionRuntime } from '../api/src/utils/browser-extension-runtime';
import { PathManager } from '../api/src/utils/path-manager';

const execute = promisify(execFile);
export const aglitBrowserExtensionStoreUrl = 'https://chromewebstore.google.com/detail/aglit-ai/bbobmchijgohbkajmidhccpdgmdfinno';
const storeExtensionId = 'bbobmchijgohbkajmidhccpdgmdfinno';

/** One inspector for setup, native readiness and the actual bundled identity. */
export async function getComputerUseBrowserStatus() {
  try {
    const { host } = browserExtensionRuntime();
    const userData = PathManager.getUserDataPath();
    const extension = host.inspect(userData);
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

export async function setupComputerUseBrowser() {
  const { resources, host, prepare, scoped } = browserExtensionRuntime();
  if (!path.isAbsolute(resources) || !fs.existsSync(path.join(resources, 'manifest.json')))
    throw new Error('The bundled Aglit AI extension is unavailable.');
  const userData = PathManager.getUserDataPath();
  const prepared = prepare(resources, userData, scoped);
  host.register(userData);
  if (process.platform === 'darwin') {
    if (!fs.existsSync('/Applications/Google Chrome.app')) throw new Error('Install Google Chrome before browser setup.');
    await execute('/usr/bin/open', ['-a', '/Applications/Google Chrome.app', 'chrome://extensions'], { timeout: 10000 });
  }
  return { extensionId: prepared.extensionId, version: prepared.version,
    extensionPath: prepared.path, setupUrl: 'chrome://extensions', storeUrl: process.env.AGLIT_DESKTOP_ENVIRONMENT ? undefined : aglitBrowserExtensionStoreUrl };
}
