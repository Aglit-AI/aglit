import { isBrowserHostedAppHostname } from '@aglit-ai/types';

import type { View } from '../stores/pageStore';

export const resolveInitialLocalView = (pathname: string): View | undefined => {
  switch (pathname) {
    case '/':
      return 'new-chat';
    case '/home':
      return 'home';
    case '/aglits':
      return 'aglits';
    case '/tasks':
      return 'tasks';
    case '/skills':
      return 'skills';
    case '/devices':
    case '/security/devices':
      return 'devices';
    case '/setup/local-employee':
      return 'local-employee-setup';
    case '/security/devices/tv':
      return 'devices-tv';
    case '/security/devices/printers':
      return 'devices-printers';
    case '/security/devices/smart-home':
      return 'devices-smart-home';
    case '/apps':
      return 'apps';
    case '/browser':
      return 'browser';
    case '/containers':
      return 'container';
    case '/computer':
      return 'computer';
    case '/terminal':
      return 'terminal';
    case '/chat':
      return 'chat';
    case '/settings':
      return 'settings';
    default:
      return undefined;
  }
};

export const resolveLocalViewPath = (view: View): string | undefined => {
  switch (view) {
    case 'new-chat':
      return '/';
    case 'home':
      return '/home';
    case 'aglits':
      return '/aglits';
    case 'tasks':
      return '/tasks';
    case 'skills':
      return '/skills';
    case 'devices':
      return '/security/devices';
    case 'local-employee-setup':
      return '/setup/local-employee';
    case 'devices-tv':
      return '/security/devices/tv';
    case 'devices-printers':
      return '/security/devices/printers';
    case 'devices-smart-home':
      return '/security/devices/smart-home';
    case 'apps':
      return '/apps';
    case 'browser':
      return '/browser';
    case 'container':
      return '/containers';
    case 'computer':
      return '/computer';
    case 'terminal':
      return '/terminal';
    case 'chat':
      return '/chat';
    case 'settings':
      return '/settings';
    default:
      return undefined;
  }
};

export const resolveBrowserHostedStartupPath = ({
  hostname,
  pathname,
  isRemotePageMode,
  isTwoFactorMode,
}: {
  hostname: string;
  pathname: string;
  isRemotePageMode: boolean;
  isTwoFactorMode: boolean;
}): string => {
  if (!isBrowserHostedAppHostname(hostname) || isRemotePageMode || isTwoFactorMode) {
    return pathname;
  }

  if (pathname === '/' || resolveInitialLocalView(pathname)) {
    return pathname;
  }

  return '/';
};
