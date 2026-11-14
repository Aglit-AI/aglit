import { desktopCapturer, shell, systemPreferences } from 'electron';
import type { NativeImage } from 'electron';
import { PermissionManager } from '../api/src/utils/permission-manager';
import { createComputerUsePermissionGuide } from './computer-use-permission-guide';
import { persistentCapturePermission, usesPersistentCaptureService, PERSISTENT_CAPTURE_PERMISSION_NAME } from './persistent-capture-permissions';

let activeGuide: ReturnType<typeof createComputerUsePermissionGuide> | undefined;

export async function getComputerUsePermissionStatus() {
  const supported = process.platform === 'darwin';
  const desktopScreenRecording = supported ? PermissionManager.getScreenRecordingStatus(systemPreferences) : 'unknown';
  const persistentScreenRecording = usesPersistentCaptureService() ? await persistentCapturePermission() : undefined;
  return {
    supported,
    desktopScreenRecording,
    persistentScreenRecording,
    screenRecording: desktopScreenRecording !== 'granted' ? desktopScreenRecording
      : persistentScreenRecording ?? desktopScreenRecording,
    accessibility: supported ? await PermissionManager.checkAccessibilityStatus() : 'unknown',
  };
}

/** Native setup only: request and observe each grant before opening the next pane. */
export async function requestComputerUsePermissions(options?: { icon?: NativeImage; permissionAppName?: string; permission?: 'screen-recording' | 'accessibility' }) {
  const supported = process.platform === 'darwin';
  const status = getComputerUsePermissionStatus;
  const requests: Array<{ permission: string; granted: boolean; openedSettings: boolean; error?: string }> = [];
  if (!supported) return { permissions: await status(), requests };

  activeGuide?.close();
  const openSettings = (permission: 'screen-recording' | 'accessibility') => permission === 'screen-recording'
    ? PermissionManager.openScreenRecordingSettings(shell)
    : PermissionManager.openAccessibilitySettings(shell);
  let guide: ReturnType<typeof createComputerUsePermissionGuide> | undefined;
  let permissionName = options?.permissionAppName ?? 'Aglit Computer Use';

  for (const step of ['persistent-screen-recording', 'screen-recording', 'accessibility'] as const) {
    const serviceStep = step === 'persistent-screen-recording';
    if (serviceStep && !usesPersistentCaptureService()) continue;
    const permission = serviceStep ? 'screen-recording' : step;
    if (options?.permission && options.permission !== permission) continue;
    const key = serviceStep ? 'persistentScreenRecording' : permission === 'screen-recording' ? 'desktopScreenRecording' : 'accessibility';
    let permissions = await status();
    if (permissions[key] === 'granted') continue;
    permissionName = serviceStep ? `${PERSISTENT_CAPTURE_PERMISSION_NAME} (screen-capture-helper)` : options?.permissionAppName ?? 'Aglit Computer Use';
    guide ??= createComputerUsePermissionGuide(openSettings, options?.icon, () => permissionName);
    activeGuide = guide;
    await guide.show(permission);
    let error: string | undefined;
    if (permission === 'screen-recording') {
      if (serviceStep) {
        if (await persistentCapturePermission(true) === 'unknown') error = 'The persistent screen capture service could not be reached.';
      } else {
        const result = await PermissionManager.requestScreenRecordingPermission(systemPreferences, desktopCapturer);
        error = result.error;
      }
    } else {
      systemPreferences.isTrustedAccessibilityClient(true);
    }
    permissions = await status();
    const openedSettings = permissions[key] !== 'granted' && await openSettings(permission);
    const request = { permission: step, granted: permissions[key] === 'granted', openedSettings, ...(error ? { error } : {}) };
    requests.push(request);
    // A permission prompt is a user-paced step, not a timed deployment gate.
    // Only a detected grant or explicit guide cancellation ends this wait.
    while (permissions[key] !== 'granted' && !guide.cancelled) {
      await new Promise(resolve => setTimeout(resolve, 1000));
      permissions = await status();
    }
    // No automatic retry, no later prompt, and no remote enable after an unapproved grant.
    if (guide.cancelled) break;
    request.granted = true;
  }
  const permissions = await status();
  if (guide?.cancelled) throw new Error('Permission setup cancelled. Anywhere Access has not been enabled.');
  if (permissions.screenRecording === 'granted' && permissions.accessibility === 'granted') await guide?.finish();
  return { permissions, requests };
}
