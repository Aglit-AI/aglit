import { buildRemoteBrowserRoutePath } from '@aglit-ai/types';

import { hasOAuthCallbackParams } from './postLoginRedirect';

export const buildAuthenticatedAppRootPath = (options: {
  deviceId?: string | null;
}): string => {
  const deviceId = options.deviceId?.trim() ?? '';

  if (deviceId) {
    return buildRemoteBrowserRoutePath('deviceHome', { deviceId: deviceId });
  }
  return '/';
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
