import { create } from 'zustand';

export type RemoteWorkspaceSelectionSnapshot = {
  deviceId: string | null;
  primaryEmployeeId: string | null;
  primaryAgentName: string | null;
  source: 'route' | 'scope' | 'workspace' | 'unknown';
};

type RemoteWorkspaceSelectionStoreState = RemoteWorkspaceSelectionSnapshot & {
  syncSelection: (snapshot: RemoteWorkspaceSelectionSnapshot) => void;
};

const DEFAULT_SELECTION: RemoteWorkspaceSelectionSnapshot = {
  deviceId: null,
  primaryEmployeeId: null,
  primaryAgentName: null,
  source: 'unknown',
};

const snapshotsEqual = (
  left: RemoteWorkspaceSelectionSnapshot,
  right: RemoteWorkspaceSelectionSnapshot
): boolean =>
  left.deviceId === right.deviceId &&
  left.primaryEmployeeId === right.primaryEmployeeId &&
  left.primaryAgentName === right.primaryAgentName &&
  left.source === right.source;

export const useRemoteWorkspaceSelectionStore = create<RemoteWorkspaceSelectionStoreState>(set => ({
  ...DEFAULT_SELECTION,
  syncSelection: snapshot =>
    set(current => (snapshotsEqual(current, snapshot) ? current : { ...current, ...snapshot })),
}));
