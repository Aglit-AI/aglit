import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execute = promisify(execFile);
export const aglitBrowserExtensionStoreUrl = 'https://chromewebstore.google.com/detail/aglit-ai/bbobmchijgohbkajmidhccpdgmdfinno';
const extensionId = 'bbobmchijgohbkajmidhccpdgmdfinno';
function metadata(file: string): Record<string, any> {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 16 * 1024 * 1024 ||
      fs.realpathSync(file) !== file || process.platform !== 'win32' && stat.uid !== process.getuid())
    throw new Error('Chrome extension metadata is unavailable');
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}
/** Inspect only the selected profile and the published Aglit identity. Never change preferences. */
export function getComputerUseBrowserStatus() {
  const root = process.platform === 'darwin' ? path.join(os.homedir(), 'Library/Application Support/Google/Chrome')
    : process.platform === 'win32' ? path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData/Local'), 'Google/Chrome/User Data')
    : path.join(os.homedir(), '.config/google-chrome');
  const result = {installed:false, enabled:false, extensionId, storeUrl:aglitBrowserExtensionStoreUrl};
  try {
    const profile = metadata(path.join(root, 'Local State')).profile?.last_used || 'Default';
    if (!/^(Default|Profile [0-9]+)$/.test(profile)) return result;
    let record: any;
    for (const name of ['Preferences', 'Secure Preferences']) {
      try { const candidate = metadata(path.join(root, profile, name)).extensions?.settings?.[extensionId]; if (candidate) record = candidate; } catch { /* Not all Chrome versions use both files. */ }
    }
    if (!record || typeof record !== 'object') return result;
    const directory = path.join(root, profile, 'Extensions', extensionId);
    const installed = fs.existsSync(directory) && fs.lstatSync(directory).isDirectory() &&
      !fs.lstatSync(directory).isSymbolicLink() && fs.readdirSync(directory, {withFileTypes:true}).some(entry => entry.isDirectory());
    const reasons = record.disable_reasons;
    const disabled = record.state === 0 || (Array.isArray(reasons) ? reasons.length > 0 : typeof reasons === 'number' ? reasons !== 0 : reasons !== undefined);
    return {...result, installed, enabled:installed && !disabled};
  } catch { return result; }
}
export async function setupComputerUseBrowser() {
  if (process.platform === 'darwin') {
    if (!fs.existsSync('/Applications/Google Chrome.app')) throw new Error('Install Google Chrome, then rerun aglit init to add the Aglit AI extension.');
    // LaunchServices reuses the running Chrome app; no profile or policy changes.
    await execute('/usr/bin/open', ['-a', '/Applications/Google Chrome.app', aglitBrowserExtensionStoreUrl], {timeout:10000});
  }
  return {storeUrl:aglitBrowserExtensionStoreUrl, extensionId};
}
