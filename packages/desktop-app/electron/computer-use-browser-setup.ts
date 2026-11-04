import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { inspect as inspectCombinedExtension, register as registerCombinedExtension } from '../../chrome-extension/browser-host.cjs';
import { prepare } from '../../chrome-extension/managed-unpacked.cjs';
import { PathManager } from '../api/src/utils/path-manager';

const execute = promisify(execFile);
export const aglitBrowserExtensionStoreUrl = 'https://chromewebstore.google.com/detail/aglit-ai/bbobmchijgohbkajmidhccpdgmdfinno';
const storeExtensionId = 'bbobmchijgohbkajmidhccpdgmdfinno';

/** One inspector for setup, native readiness and the actual bundled identity. */
export function getComputerUseBrowserStatus() {
  try {
    const extension = inspectCombinedExtension(PathManager.getUserDataPath());
    return { installed: extension.installed, enabled: extension.enabled,
      extensionId: extension.id, version: extension.version, storeUrl: aglitBrowserExtensionStoreUrl };
  } catch {
    return { installed: false, enabled: false, extensionId: storeExtensionId, storeUrl: aglitBrowserExtensionStoreUrl };
  }
}

export async function setupComputerUseBrowser() {
  const source = process.env.NODE_ENV === 'development'
    ? process.env.AGLIT_DEV_SOURCE_ROOT || PathManager.findWorkspaceRoot() : null;
  const resources = source ? path.join(source, 'packages/chrome-extension')
    : path.join(process.resourcesPath, 'chrome-extension');
  if (!path.isAbsolute(resources) || !fs.existsSync(path.join(resources, 'manifest.json')))
    throw new Error('The bundled Aglit AI extension is unavailable.');
  const userData = PathManager.getUserDataPath();
  const prepared = prepare(resources, userData, false);
  registerCombinedExtension(userData);
  if (process.platform === 'darwin') {
    if (!fs.existsSync('/Applications/Google Chrome.app')) throw new Error('Install Google Chrome before browser setup.');
    await execute('/usr/bin/open', ['-a', '/Applications/Google Chrome.app', 'chrome://extensions'], { timeout: 10000 });
  }
  return { extensionId: prepared.extensionId, version: prepared.version,
    extensionPath: prepared.path, setupUrl: 'chrome://extensions', storeUrl: aglitBrowserExtensionStoreUrl };
}
