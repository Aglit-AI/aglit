import type { RemoteDesktopDevice } from '@aglit-ai/public-api-client';
import { buildRemoteBrowserRoutePath } from '@aglit-ai/types';

import { hasOAuthCallbackParams } from './postLoginRedirect';

export type AppRootWorkspaceRedirectTarget = {
  deviceId: string;
  workspaceId: string;
};

export const buildAuthenticatedAppRootPath = (options: {
  deviceId?: string | null;
  workspaceId?: string | null;
}): string => {
  const deviceId = options.deviceId?.trim() ?? '';
  const workspaceId = options.workspaceId?.trim() ?? '';

  if (deviceId && workspaceId) {
    return buildRemoteBrowserRoutePath('deviceWorkspaceChat', {
      deviceId,
      workspaceId,
    });
  }
  if (deviceId) {
    return buildRemoteBrowserRoutePath('deviceChat', { deviceId });
  }
  return '/';
};

export const selectFirstBackendOrderedDeviceWorkspace = (
  devices: RemoteDesktopDevice[] | null | undefined
): AppRootWorkspaceRedirectTarget | null => {
  if (!Array.isArray(devices) || devices.length === 0) {
    return null;
  }

  for (const device of devices) {
    if (device.enabled === false) {
      continue;
    }

    const deviceId = typeof device.deviceId === 'string' ? device.deviceId.trim() : '';
    if (!deviceId || !Array.isArray(device.managedWorkspaces)) {
      continue;
    }

    const workspace = device.managedWorkspaces.find(
      item => typeof item.workspaceId === 'string' && item.workspaceId.trim().length > 0
    );
    const workspaceId = workspace?.workspaceId?.trim() ?? '';
    if (workspaceId) {
      return { deviceId, workspaceId };
    }
  }

  return null;
};

export const clearAuthenticatedLoginIntent = (search: string): string => {
  const params = new URLSearchParams(search);
  params.delete('login');
  params.delete('provider');
  const nextSearch = params.toString();
  return nextSearch ? `?${nextSearch}` : '';
};

export const shouldAutoNavigateAuthenticatedAppRoot = (options: {
  pathname: string;
  search: string;
  hasPendingPostLoginRedirect: boolean;
}): boolean => {
  if (options.pathname !== '/' || options.hasPendingPostLoginRedirect) {
    return false;
  }

  const params = new URLSearchParams(options.search);
  return !params.has('redirectTo') && !hasOAuthCallbackParams(options.search);
};
