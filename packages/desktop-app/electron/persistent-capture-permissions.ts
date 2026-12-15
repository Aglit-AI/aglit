import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { promisify } from 'node:util';
import { PathManager } from '../api/src/utils/path-manager';
import { verifyScreenControlExecutable } from '../api/src/services/core/screen-control-native';

import { isAbsolute } from 'node:path';
import { desktopEnvironment } from './desktop-environment';
const { descriptor } = require('../shared/screen-control-identity.cjs');

const runHelper = promisify(execFile);
export const SCREEN_CONTROL_IDENTITY = descriptor(desktopEnvironment?.environment ?? (PathManager.isDevMode() ? 'dev' : 'production'));
export const PERSISTENT_CAPTURE_PERMISSION_NAME: string = SCREEN_CONTROL_IDENTITY.productName;
export type ScreenControlPermissionStatus = {
  nativePermissionPanelVisible?: boolean;
  protocolVersion: 1; environment: 'production' | 'staging' | 'dev'; bundleIdentifier: string;
  bundlePath: string; servicePid: number; accessibilityTrusted: boolean;
  screenCaptureGranted: boolean; allGranted: boolean; screenRecording: 'granted' | 'denied';
};

export function usesPersistentCaptureService(): boolean {
  return process.platform === 'darwin';
}

/** Status is silent. Requests are only for explicit local permission setup.
 * Never infer this owner's grants from Electron, an upstream app, or a ready/fallback response. */
export async function screenControlPermissionStatus(request?: 'screen-recording' | 'accessibility'): Promise<ScreenControlPermissionStatus | undefined> {
  if (!usesPersistentCaptureService()) return undefined;
  const helper = PathManager.getScreenCaptureHelperCandidates().find(candidate => existsSync(candidate));
  if (!helper) return undefined;
  try {
    const command = request === 'screen-recording' ? 'request-screen-recording' : request === 'accessibility' ? 'request-accessibility' : 'permission-status';
    const executable = await verifyScreenControlExecutable(helper);
    const { stdout } = await runHelper(executable, ['--capture-connect', command], {
      timeout: request ? 120000 : 15000,
      maxBuffer: 65536,
      windowsHide: true,
    });
    const result = JSON.parse(stdout.trim());
    if (result.protocolVersion !== 1 || result.environment !== SCREEN_CONTROL_IDENTITY.environment ||
      result.bundleIdentifier !== SCREEN_CONTROL_IDENTITY.appId ||
      typeof result.bundlePath !== 'string' || !isAbsolute(result.bundlePath) || !result.bundlePath.endsWith('.app') ||
      !Number.isInteger(result.servicePid) || result.servicePid <= 1 ||
      typeof result.accessibilityTrusted !== 'boolean' || typeof result.screenCaptureGranted !== 'boolean' ||
      result.allGranted !== (result.accessibilityTrusted && result.screenCaptureGranted) ||
      result.screenRecording !== (result.screenCaptureGranted ? 'granted' : 'denied')) return undefined;
    return result as ScreenControlPermissionStatus;
  } catch {
    return undefined;
  }
}

export async function persistentCapturePermission(request = false): Promise<'granted' | 'denied' | 'unknown'> {
  return (await screenControlPermissionStatus(request ? 'screen-recording' : undefined))?.screenRecording ?? 'unknown';
}
