import { useState } from 'react';

type BootstrapTarget = {
  deviceId: string | null;
  view: string;
  sessionId: string | null;
};

/** Reset route-owned results before committing the first render of a new target. */
export function useRemoteBootstrapRouteTransition(
  target: BootstrapTarget,
  reset: (employeeChanged: boolean) => void
): void {
  const [previous, setPrevious] = useState(target);
  if (
    previous.deviceId !== target.deviceId ||
    previous.view !== target.view ||
    previous.sessionId !== target.sessionId
  ) {
    setPrevious(target);
    reset(previous.deviceId !== target.deviceId);
  }
}
