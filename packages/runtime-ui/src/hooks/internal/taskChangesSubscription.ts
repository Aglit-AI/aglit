import { subscribeDeviceChanges } from './deviceChangesSubscription';

type Scope = { deviceId: string; workspaceId?: string };

export const subscribeTaskChanges = (
  identity: string,
  scope: Scope | undefined,
  listener: () => void,
  reconcileUnchanged?: () => void
): (() => void) => subscribeDeviceChanges(identity, scope, 'tasks', listener, reconcileUnchanged);
