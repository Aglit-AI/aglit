import { desktopCapturer, shell, systemPreferences } from 'electron';
import type { NativeImage } from 'electron';
import { PermissionManager } from '../api/src/utils/permission-manager';
import { createComputerUsePermissionGuide } from './computer-use-permission-guide';

let activeGuide: ReturnType<typeof createComputerUsePermissionGuide> | undefined;

export async function getComputerUsePermissionStatus() {
  const supported = process.platform === 'darwin';
  return {
    supported,
    screenRecording: supported ? PermissionManager.getScreenRecordingStatus(systemPreferences) : 'unknown',
    accessibility: supported ? await PermissionManager.checkAccessibilityStatus() : 'unknown',
  };
}

/** Native setup only: request and observe each grant before opening the next pane. */
export async function requestComputerUsePermissions(options?: { icon?: NativeImage; permissionAppName?: string }) {
  const supported = process.platform === 'darwin';
  const status = getComputerUsePermissionStatus;
  const requests: Array<{ permission: string; granted: boolean; openedSettings: boolean; error?: string }> = [];
  if (!supported) return { permissions: await status(), requests };

  activeGuide?.close();
  const openSettings = (permission: 'screen-recording' | 'accessibility') => permission === 'screen-recording'
    ? PermissionManager.openScreenRecordingSettings(shell)
    : PermissionManager.openAccessibilitySettings(shell);
  let guide: ReturnType<typeof createComputerUsePermissionGuide> | undefined;

  for (const permission of ['screen-recording', 'accessibility'] as const) {
    const key = permission === 'screen-recording' ? 'screenRecording' : 'accessibility';
    let permissions = await status();
    if (permissions[key] === 'granted') continue;
    guide ??= createComputerUsePermissionGuide(openSettings, options?.icon, options?.permissionAppName);
    activeGuide = guide;
    await guide.show(permission);
    let error: string | undefined;
    if (permission === 'screen-recording') {
      const result = await PermissionManager.requestScreenRecordingPermission(systemPreferences, desktopCapturer);
      error = result.error;
    } else {
      systemPreferences.isTrustedAccessibilityClient(true);
    }
    permissions = await status();
    const openedSettings = permissions[key] !== 'granted' && await openSettings(permission);
    const request = { permission, granted: permissions[key] === 'granted', openedSettings, ...(error ? { error } : {}) };
    requests.push(request);
    const deadline = Date.now() + 110000;
    while (permissions[key] !== 'granted' && Date.now() < deadline && !guide.cancelled) {
      await new Promise(resolve => setTimeout(resolve, 1000));
      permissions = await status();
    }
    // No automatic retry, no later prompt, and no remote enable after an unapproved grant.
    if (guide.cancelled) break;
    if (permissions[key] !== 'granted') { await guide.pause(); break; }
    request.granted = true;
  }
  const permissions = await status();
  if (guide?.cancelled) throw new Error('Permission setup cancelled. Anywhere Access has not been enabled.');
  if (permissions.screenRecording === 'granted' && permissions.accessibility === 'granted') await guide?.finish();
  return { permissions, requests };
}
