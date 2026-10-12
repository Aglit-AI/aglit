import * as fs from 'fs';
import { execFileSync } from 'child_process';

/** Verify installed Chrome without launching a window or using a bundled browser. */
export const isUsableLinuxChromeExecutable = (candidatePath: string): boolean => {
  try {
    fs.accessSync(candidatePath, fs.constants.X_OK);
    if (!fs.statSync(candidatePath).isFile()) return false;
    const resolved = fs.realpathSync.native(candidatePath);
    if ([candidatePath, resolved].some(file => /\/ms-playwright\//i.test(file.replace(/\\/g, '/')))) return false;
    const version = execFileSync(candidatePath, ['--version'], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 5000,
    });
    return /(google chrome|chromium)/i.test(version) && !/requires the chromium snap|cannot communicate with server/i.test(version);
  } catch { return false; }
};
