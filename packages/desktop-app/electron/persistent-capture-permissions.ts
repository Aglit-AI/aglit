import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { promisify } from 'node:util';
import { PathManager } from '../api/src/utils/path-manager';

const runHelper = promisify(execFile);
export const PERSISTENT_CAPTURE_PERMISSION_NAME = 'Aglit Screen Capture Helper';

export function usesPersistentCaptureService(): boolean {
  return process.platform === 'darwin' && !PathManager.isDevMode() && process.env.AGLIT_LOCAL_GUEST !== '1';
}

/** Status is silent. Request is called only from the explicit local permission setup action. */
export async function persistentCapturePermission(request = false): Promise<'granted' | 'denied' | 'unknown'> {
  if (!usesPersistentCaptureService()) return 'unknown';
  const helper = PathManager.getScreenCaptureHelperCandidates().find(candidate => existsSync(candidate));
  if (!helper) return 'unknown';
  try {
    const { stdout } = await runHelper(helper, ['--capture-connect', request ? 'request-screen-recording' : 'permission-status'], {
      timeout: request ? 120000 : 15000,
      maxBuffer: 65536,
      windowsHide: true,
    });
    const result = JSON.parse(stdout.trim());
    // A ready response from the app-owned fallback is not a persistent service grant.
    if (!Number.isInteger(result.servicePid) || result.servicePid <= 1) return 'unknown';
    return result.screenRecording === 'granted' || result.screenRecording === 'denied'
      ? result.screenRecording : 'unknown';
  } catch {
    return 'unknown';
  }
}
