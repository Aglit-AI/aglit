import { useToastStore } from '../hooks/useToast';

type SupportedMacOSPermission = 'accessibility' | 'screen-recording';

type PermissionRecoveryMatch = {
  permission: SupportedMacOSPermission;
  toastMessage: string;
};

const ACCESSIBILITY_PATTERNS = [
  /accessibility permission/i,
  /privacy\s*&\s*security\s*>\s*accessibility/i,
  /requires accessibility permissions/i,
  /grant .*accessibility/i,
];

const SCREEN_RECORDING_PATTERNS = [
  /screen recording permission/i,
  /privacy\s*&\s*security\s*>\s*screen recording/i,
  /screen capture permission/i,
  /enable "aglit ai"[, ]*then restart/i,
];

const REQUEST_COOLDOWN_MS = 15000;
const lastRequestAtByPermission = new Map<SupportedMacOSPermission, number>();

type MacOSPermissionBridge = {
  requestMacOSPermission: (permission: SupportedMacOSPermission) => Promise<{
    supported: boolean;
    granted?: boolean;
    openedSettings?: boolean;
    error?: string;
  }>;
};

const getMacOSPermissionBridge = (): MacOSPermissionBridge | undefined => {
  if (typeof window === 'undefined' || !/Mac/i.test(navigator.platform || '')) {
    return undefined;
  }

  const bridge = (window as Window & { electronAPI?: MacOSPermissionBridge }).electronAPI;
  return typeof bridge?.requestMacOSPermission === 'function' ? bridge : undefined;
};

const normalizeErrorText = (value: string): string => value.trim().toLowerCase();

export const resolveMacOSPermissionRecovery = (
  toolName: string,
  errorText: string
): PermissionRecoveryMatch | null => {
  const normalizedToolName = toolName.trim().toLowerCase();
  const normalizedErrorText = normalizeErrorText(errorText);

  // Native Codex grants belong to the signed native runtime, not Aglit AI.
  // Opening Aglit's permission settings would direct the user to the wrong app.
  if (normalizedToolName === 'p1_computer_use' || normalizedToolName === 'p1_browser_use') {
    return null;
  }

  if (!normalizedErrorText) {
    return null;
  }

  if (
    normalizedToolName.startsWith('p1_desktop') &&
    ACCESSIBILITY_PATTERNS.some(pattern => pattern.test(normalizedErrorText))
  ) {
    return {
      permission: 'accessibility',
      toastMessage:
        'Opened macOS Accessibility settings for Aglit AI. Enable it there, then retry.',
    };
  }

  if (SCREEN_RECORDING_PATTERNS.some(pattern => pattern.test(normalizedErrorText))) {
    return {
      permission: 'screen-recording',
      toastMessage:
        'Opened macOS Screen Recording settings for Aglit AI. Enable it there, then restart the app.',
    };
  }

  return null;
};

const shouldThrottlePermissionRequest = (permission: SupportedMacOSPermission): boolean => {
  const now = Date.now();
  const lastRequestAt = lastRequestAtByPermission.get(permission) ?? 0;
  if (now - lastRequestAt < REQUEST_COOLDOWN_MS) {
    return true;
  }
  lastRequestAtByPermission.set(permission, now);
  return false;
};

export const maybeRecoverMacOSPermissionFromToolError = async (
  toolName: string,
  errorText: string
): Promise<boolean> => {
  const bridge = getMacOSPermissionBridge();
  if (!bridge) {
    return false;
  }

  const recovery = resolveMacOSPermissionRecovery(toolName, errorText);
  if (!recovery || shouldThrottlePermissionRequest(recovery.permission)) {
    return false;
  }

  const addToast = useToastStore.getState().addToast;

  try {
    const response = await bridge.requestMacOSPermission(recovery.permission);
    if (!response?.supported) {
      return false;
    }

    if (response.error) {
      addToast(response.error, 'error', 10000);
      return true;
    }

    if (response.granted) {
      addToast(
        recovery.permission === 'accessibility'
          ? 'Accessibility permission is already enabled for Aglit AI.'
          : 'Screen Recording permission is already enabled for Aglit AI.',
        'success',
        6000
      );
      return true;
    }

    if (response.openedSettings) {
      addToast(recovery.toastMessage, 'info', 10000);
      return true;
    }

    addToast(
      recovery.permission === 'accessibility'
        ? 'Aglit AI needs macOS Accessibility permission. Open System Settings > Privacy & Security > Accessibility and enable it.'
        : 'Aglit AI needs macOS Screen Recording permission. Open System Settings > Privacy & Security > Screen Recording and enable it.',
      'info',
      10000
    );
    return true;
  } catch (error) {
    addToast(
      error instanceof Error ? error.message : 'Unable to request macOS permission.',
      'error',
      10000
    );
    return true;
  }
};

export const __resetDesktopPermissionRecoveryStateForTests = (): void => {
  lastRequestAtByPermission.clear();
};
