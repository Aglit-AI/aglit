import { desktopCapturer, shell, systemPreferences } from 'electron';
import { PermissionManager } from '../api/src/utils/permission-manager';

export async function getComputerUsePermissionStatus() {
  const supported = process.platform === 'darwin';
  return {
    supported,
    screenRecording: supported ? PermissionManager.getScreenRecordingStatus(systemPreferences) : 'unknown',
    accessibility: supported ? await PermissionManager.checkAccessibilityStatus() : 'unknown',
  };
}

/** Native setup only: request and observe each grant before opening the next pane. */
export async function requestComputerUsePermissions() {
  const supported = process.platform === 'darwin';
  const status = getComputerUsePermissionStatus;
  const requests: Array<{ permission: string; granted: boolean; openedSettings: boolean; error?: string }> = [];
  if (!supported) return { permissions: await status(), requests };

  for (const permission of ['screen-recording', 'accessibility'] as const) {
    const key = permission === 'screen-recording' ? 'screenRecording' : 'accessibility';
    let permissions = await status();
    if (permissions[key] === 'granted') continue;
    let error: string | undefined;
    if (permission === 'screen-recording') {
      const result = await PermissionManager.requestScreenRecordingPermission(systemPreferences, desktopCapturer);
      error = result.error;
    } else {
      systemPreferences.isTrustedAccessibilityClient(true);
    }
    permissions = await status();
    const openedSettings = permissions[key] !== 'granted' && (permission === 'screen-recording'
      ? await PermissionManager.openScreenRecordingSettings(shell)
      : await PermissionManager.openAccessibilitySettings(shell));
    const request = { permission, granted: permissions[key] === 'granted', openedSettings, ...(error ? { error } : {}) };
    requests.push(request);
    const deadline = Date.now() + 110000;
    while (permissions[key] !== 'granted' && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 1000));
      permissions = await status();
    }
    // No automatic retry, no later prompt, and no remote enable after an unapproved grant.
    if (permissions[key] !== 'granted') break;
    request.granted = true;
  }
  return { permissions: await status(), requests };
}
