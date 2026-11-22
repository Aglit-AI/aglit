import { isBrowserHostedAppHostname } from '@aglit-ai/types';

import type { View } from '../stores/pageStore';

export const resolveInitialLocalView = (pathname: string): View | undefined => {
  switch (pathname) {
    case '/':
    case '/projects':
    case '/code':
      return 'new-chat';
    case '/home':
      return 'home';
    case '/aglits':
      return 'aglits';
    case '/tasks':
      return 'tasks';
    case '/skills':
      return 'skills';
    case '/setup/local-employee':
      return 'local-employee-setup';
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
