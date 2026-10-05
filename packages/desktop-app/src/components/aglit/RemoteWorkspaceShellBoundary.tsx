import type { ReactNode } from 'react';

import type { RemoteBootstrapStatus } from '../../stores/remoteBootstrapStore';

/** Retain account UI during employee bootstrap, without granting runtime readiness. */
export function RemoteWorkspaceShellBoundary({
  status,
  remoteAuthenticated,
  fallback,
  children,
}: {
  status: RemoteBootstrapStatus;
  remoteAuthenticated: boolean;
  fallback: ReactNode;
  children: ReactNode;
}) {
  const showShell = status === 'authenticated' || (status === 'booting' && remoteAuthenticated);
  return showShell ? children : fallback;
}
