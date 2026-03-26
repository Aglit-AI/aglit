import { describe, expect, it, jest, beforeEach } from '@jest/globals';

import { useToastStore } from '../hooks/useToast';
import {
  __resetDesktopPermissionRecoveryStateForTests,
  maybeRecoverMacOSPermissionFromToolError,
  resolveMacOSPermissionRecovery,
} from './desktopPermissionRecovery';

describe('desktopPermissionRecovery', () => {
  beforeEach(() => {
    __resetDesktopPermissionRecoveryStateForTests();
    useToastStore.setState({ toasts: [] });
    jest.restoreAllMocks();

    Object.defineProperty(window, 'electronAPI', {
      value: {
        requestMacOSPermission: jest.fn(),
      },
      configurable: true,
      writable: true,
    });

    Object.defineProperty(window.navigator, 'platform', {
      value: 'MacIntel',
      configurable: true,
    });
  });

  it('detects accessibility failures from desktop tool errors', () => {
    expect(
      resolveMacOSPermissionRecovery(
        'p1_desktop',
        'Accessibility permission denied. Aglit AI requires Accessibility permissions to automate the desktop.'
      )
    ).toEqual({
      permission: 'accessibility',
      toastMessage:
        'Opened macOS Accessibility settings for Aglit AI. Enable it there, then retry.',
    });
  });

  it('detects screen recording failures from capture errors', () => {
    expect(
      resolveMacOSPermissionRecovery(
        'p1_desktop',
        'Screen recording permission required. Current status: denied. Please grant permission in System Settings > Privacy & Security > Screen Recording.'
      )
    ).toEqual({
      permission: 'screen-recording',
      toastMessage:
        'Opened macOS Screen Recording settings for Aglit AI. Enable it there, then restart the app.',
    });
  });

  it('requests the permission once and suppresses duplicate prompts inside the cooldown', async () => {
    const requestMacOSPermission = jest
      .fn<() => Promise<any>>()
      .mockResolvedValue({
        supported: true,
        granted: false,
        openedSettings: true,
        status: 'denied',
      });

    Object.defineProperty(window, 'electronAPI', {
      value: { requestMacOSPermission },
      configurable: true,
      writable: true,
    });

    const first = await maybeRecoverMacOSPermissionFromToolError(
      'p1_desktop',
      'Accessibility permission denied. Please grant permission in System Settings > Privacy & Security > Accessibility.'
    );
    const second = await maybeRecoverMacOSPermissionFromToolError(
      'p1_desktop',
      'Accessibility permission denied. Please grant permission in System Settings > Privacy & Security > Accessibility.'
    );

    expect(first).toBe(true);
    expect(second).toBe(false);
    expect(requestMacOSPermission).toHaveBeenCalledTimes(1);
    expect(useToastStore.getState().toasts).toHaveLength(1);
    expect(useToastStore.getState().toasts[0]?.message).toContain(
      'Opened macOS Accessibility settings'
    );
  });
});
