import { shell } from 'electron';
import type { NativeImage } from 'electron';
import { PermissionManager } from '../api/src/utils/permission-manager';
import { createComputerUsePermissionGuide } from './computer-use-permission-guide';
import { screenControlPermissionStatus, SCREEN_CONTROL_IDENTITY } from './persistent-capture-permissions';

let activeGuide: ReturnType<typeof createComputerUsePermissionGuide> | undefined;

export async function getComputerUsePermissionStatus() {
  const supported = process.platform === 'darwin';
  const owner = supported ? await screenControlPermissionStatus() : undefined;
  const screenRecording = owner?.screenRecording ?? 'unknown';
  const accessibility = owner ? (owner.accessibilityTrusted ? 'granted' : 'denied') : 'unknown';
  return {
    supported,
    persistentScreenRecording: screenRecording,
    screenRecording,
    accessibility,
    nativePermissionPanelVisible: owner?.nativePermissionPanelVisible === true,
    permissionOwner: owner ? { ...SCREEN_CONTROL_IDENTITY, bundlePath: owner.bundlePath, servicePid: owner.servicePid } : undefined,
  };
}

/** Native setup only: request and observe each grant before opening the next pane. */
export async function requestComputerUsePermissions(options?: { icon?: NativeImage; permissionAppName?: string; permission?: 'screen-recording' | 'accessibility'; signal?: AbortSignal }) {
  const supported = process.platform === 'darwin';
  const status = getComputerUsePermissionStatus;
  const requests: Array<{ permission: string; granted: boolean; openedSettings: boolean; error?: string }> = [];
  if (!supported) return { permissions: await status(), requests };

  const signal = options?.signal;
  signal?.throwIfAborted();
  activeGuide?.close();
  const openSettings = (permission: 'screen-recording' | 'accessibility') => permission === 'screen-recording'
    ? PermissionManager.openScreenRecordingSettings(shell)
    : PermissionManager.openAccessibilitySettings(shell);
  let guide: ReturnType<typeof createComputerUsePermissionGuide> | undefined;
  const permissionName = SCREEN_CONTROL_IDENTITY.productName;
  const assertOwner = (permissions: Awaited<ReturnType<typeof status>>) => {
    if (!permissions.permissionOwner) {
      guide?.close();
      throw new Error(`${permissionName} is unavailable or has an incompatible identity. Update the native Screen Control component before granting permissions.`);
    }
  };

  let cancel: (() => void) | undefined;
  const disconnected = signal && new Promise<never>((_resolve, reject) => {
    cancel = () => {
      guide?.close();
      reject(signal.reason);
    };
    signal.addEventListener('abort', cancel, { once: true });
  });
  const wait = <T>(operation: Promise<T>) =>
    disconnected ? Promise.race([operation, disconnected]) : operation;
  try {
    for (const permission of ['screen-recording', 'accessibility'] as const) {
      if (options?.permission && options.permission !== permission) continue;
      const key = permission === 'screen-recording' ? 'screenRecording' : 'accessibility';
      let permissions = await wait(status());
      assertOwner(permissions);
      if (permissions[key] === 'granted') continue;
      const requested = await wait(screenControlPermissionStatus(permission));
      if (!requested) {
        guide?.close();
        throw new Error(`${permissionName} could not request ${permission}. Setup has not advanced.`);
      }
      const nativePanel = requested.nativePermissionPanelVisible === true;
      if (!nativePanel && requested[key === 'screenRecording' ? 'screenCaptureGranted' : 'accessibilityTrusted'] !== true) {
        guide ??= createComputerUsePermissionGuide(openSettings, options?.icon, permissionName, permissions.permissionOwner?.bundlePath);
        activeGuide = guide;
        await wait(guide.show(permission));
      }
      permissions = await wait(status());
      assertOwner(permissions);
      const openedSettings = permissions[key] !== 'granted' && await wait(openSettings(permission));
      const request = { permission, granted: permissions[key] === 'granted', openedSettings };
      requests.push(request);
      // A disconnected terminal can leave the native guide open. Release the
      // setup command after a bounded wait so a later init can resume.
      const deadline = Date.now() + 120_000;
      const originalOwnerPid = requested.servicePid;
      while (permissions[key] !== 'granted' && !guide?.cancelled && Date.now() < deadline) {
        if (nativePanel && permissions.permissionOwner &&
            permissions.permissionOwner.servicePid === originalOwnerPid && !permissions.nativePermissionPanelVisible) break;
        await wait(new Promise(resolve => setTimeout(resolve, 1000)));
        // macOS can quit and reopen the helper to apply Screen Recording.
        // Wait for a fresh reply from the verified owner before advancing.
        permissions = await wait(status());
      }
      // No automatic retry, no later prompt, and no remote enable after an unapproved grant.
      if (guide?.cancelled) break;
      if (permissions[key] !== 'granted') {
        guide?.close();
        throw new Error(`Enable ${permissionName} in System Settings, then rerun aglit init to continue.`);
      }
      request.granted = true;
    }
    const permissions = await wait(status());
    if (guide?.cancelled) throw new Error('Permission setup cancelled. Anywhere Access has not been enabled.');
    if (guide && permissions.screenRecording === 'granted' && permissions.accessibility === 'granted') await wait(guide.finish());
    return { permissions, requests };
  } finally {
    if (cancel) signal?.removeEventListener('abort', cancel);
  }
}
