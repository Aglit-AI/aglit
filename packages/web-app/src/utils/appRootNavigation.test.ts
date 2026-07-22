import { describe, expect, it } from '@jest/globals';
import type { RemoteDesktopDevice } from '@aglit-ai/public-api-client';

import {
  buildAuthenticatedAppRootPath,
  clearAuthenticatedLoginIntent,
  selectFirstBackendOrderedDeviceWorkspace,
  shouldAutoNavigateAuthenticatedAppRoot,
} from './appRootNavigation';

describe('authenticated app-root navigation', () => {
  it('builds the canonical chats route for the first resolved device and workspace', () => {
    expect(
      buildAuthenticatedAppRootPath({
        deviceId: 'first-device',
        workspaceId: 'first-workspace',
      })
    ).toBe('/devices/first-device/workspaces/first-workspace/chats');
  });

  it('keeps incomplete root resolution on a chat entry route', () => {
    expect(buildAuthenticatedAppRootPath({ deviceId: 'first-device' })).toBe(
      '/devices/first-device/chats'
    );
    expect(buildAuthenticatedAppRootPath({})).toBe('/');
  });

  it('selects the first backend-ordered enabled device with a selectable workspace', () => {
    const devices = [
      {
        deviceId: 'disabled-device',
        enabled: false,
        managedWorkspaces: [{ workspaceId: 'disabled-workspace' }],
      },
      {
        deviceId: 'first-selectable-device',
        enabled: true,
        managedWorkspaces: [{ workspaceId: 'first-workspace' }],
      },
      {
        deviceId: 'later-device',
        enabled: true,
        managedWorkspaces: [{ workspaceId: 'later-workspace' }],
      },
    ] as RemoteDesktopDevice[];

    expect(selectFirstBackendOrderedDeviceWorkspace(devices)).toEqual({
      deviceId: 'first-selectable-device',
      workspaceId: 'first-workspace',
    });
  });

  it('clears stale login intent after authentication while preserving unrelated params', () => {
    expect(clearAuthenticatedLoginIntent('?login=1&provider=google&campaign=summer')).toBe(
      '?campaign=summer'
    );
  });

  it('auto-navigates authenticated users even when the rendered URL still has login intent', () => {
    expect(
      shouldAutoNavigateAuthenticatedAppRoot({
        pathname: '/',
        search: '?login=1&provider=google',
        hasPendingPostLoginRedirect: false,
      })
    ).toBe(true);
  });

  it('does not race a pending explicit redirect or OAuth callback', () => {
    expect(
      shouldAutoNavigateAuthenticatedAppRoot({
        pathname: '/',
        search: '',
        hasPendingPostLoginRedirect: true,
      })
    ).toBe(false);
    expect(
      shouldAutoNavigateAuthenticatedAppRoot({
        pathname: '/',
        search: '?code=oauth-code&state=oauth-state',
        hasPendingPostLoginRedirect: false,
      })
    ).toBe(false);
  });
});
