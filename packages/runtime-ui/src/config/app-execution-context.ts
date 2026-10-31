import {isCustomerHostGuestView} from '../api/customer-host-transport';
import {
  isBrowserHostedAppHostname,
  isVanityWorkspaceHostname,
} from '@aglit-ai/types';

import { getRemoteRuntime, hasRemoteWorkspaceContext } from './remote-runtime';
import { isRemoteBrowserRoutePath } from './remote-route-paths';

export type AppExecutionContext =
  | 'desktop-local'
  | 'browser-app'
  | 'browser-remote-workspace'
  | 'browser-remote-public';

export const isElectronDesktopContext = (): boolean => {
  if(typeof window==='undefined')return false;
  const api=(window as any).electronAPI;
  // The thin host exposes no generic desktop IPC. Its setup bridge must not
  // make optional cloud Console navigation bootstrap the physical computer.
  if(api?.customerSetup&&typeof api.invoke!=='function')return isCustomerHostGuestView();
  return Boolean(api);
};

export const resolveAppExecutionContext = (): AppExecutionContext => {
  if (typeof window === 'undefined') {
    return 'desktop-local';
  }

  if (isElectronDesktopContext()) {
    return 'desktop-local';
  }

  const runtime = getRemoteRuntime();
  if (runtime.enabled) {
    return hasRemoteWorkspaceContext(runtime)
      ? 'browser-remote-workspace'
      : 'browser-remote-public';
  }

  if (isRemoteBrowserRoutePath(window.location.pathname || '')) {
    return 'browser-remote-workspace';
  }

  if (isBrowserHostedAppHostname(window.location.hostname)) {
    return 'browser-app';
  }

  if (isVanityWorkspaceHostname(window.location.hostname)) {
    return 'browser-remote-public';
  }

  return 'browser-app';
};

export const isBrowserHostedAppContext = (): boolean =>
  resolveAppExecutionContext() === 'browser-app';

export const isRemoteBrowserContext = (): boolean => {
  const context = resolveAppExecutionContext();
  return context === 'browser-remote-workspace' || context === 'browser-remote-public';
};
