import { useRef, type ReactNode } from 'react';

import type { RemoteBootstrapStatus } from '../../stores/remoteBootstrapStore';

/** Shell lifetime is independent of selected-employee transport readiness. */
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
  const admitted = useRef(false);
  const unavailable = status === 'error' || (remoteAuthenticated && deviceUnavailable);
  const showShell = !unavailable &&
    (status === 'authenticated' || (status === 'booting' && remoteAuthenticated));
  if (showShell) admitted.current = true;
  // Actual account revocation clears the private subtree. A transient employee
  // reconnect retains it; bootstrap/API guards still deny the new scope's reads.
  if (!remoteAuthenticated && status !== 'booting') admitted.current = false;
  return (
    <div className="relative h-full w-full">
      <div
        className="h-full w-full"
        hidden={!showShell}
        inert={!showShell}
        aria-hidden={!showShell || undefined}
      >
        {admitted.current ? children : null}
      </div>
      {!showShell ? (unavailable ? unavailableFallback ?? fallback : fallback) : null}
    </div>
  );
}
