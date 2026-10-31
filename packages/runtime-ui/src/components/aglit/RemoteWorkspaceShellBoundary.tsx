import type { ReactNode } from 'react';

import type { RemoteBootstrapStatus } from '../../stores/remoteBootstrapStore';

/** Retain account UI during employee bootstrap, without granting runtime readiness. */
export function RemoteWorkspaceShellBoundary({
  status,
  remoteAuthenticated,
  deviceUnavailable = false,
  unavailableFallback,
  fallback,
  children,
}: {
  status: RemoteBootstrapStatus;
  remoteAuthenticated: boolean;
  deviceUnavailable?: boolean;
  unavailableFallback?: ReactNode;
  fallback: ReactNode;
  children: ReactNode;
}) {
  // Account navigation can recover a failed employee connection without mounting
  // that employee's runtime content or treating it as authorized.
  if (
    remoteAuthenticated &&
    deviceUnavailable &&
    (status === 'error' || status === 'authenticated')
  ) {
    return unavailableFallback ?? fallback;
  }
  const showShell = status === 'authenticated' || (status === 'booting' && remoteAuthenticated);
  return showShell ? children : fallback;
}
