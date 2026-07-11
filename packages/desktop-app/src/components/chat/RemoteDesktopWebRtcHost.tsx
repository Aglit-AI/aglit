import type React from 'react';

/**
 * Compatibility shell for existing app composition. Remote desktop publishing is
 * process-owned; mounting or replacing a UI generation must never own its lifecycle.
 */
export function RemoteDesktopWebRtcHostProvider({
  children,
}: {
  sessionId?: string | null;
  children?: React.ReactNode;
}) {
  return <>{children}</>;
}
