import { create } from 'zustand';

export type RemoteWorkspaceSelectionSnapshot = {
  workspaceId: string | null;
  deviceId: string | null;
  primaryAgentId: string | null;
  primaryAgentName: string | null;
  selectedWorkspaceId: string | null;
  headerWorkspaceId: string | null;
  source: 'route' | 'scope' | 'workspace' | 'unknown';
};

type RemoteWorkspaceSelectionStoreState = RemoteWorkspaceSelectionSnapshot & {
  syncSelection: (snapshot: RemoteWorkspaceSelectionSnapshot) => void;
};

const DEFAULT_SELECTION: RemoteWorkspaceSelectionSnapshot = {
  workspaceId: null,
  deviceId: null,
  primaryAgentId: null,
  primaryAgentName: null,
  selectedWorkspaceId: null,
  headerWorkspaceId: null,
  source: 'unknown',
};

const snapshotsEqual = (
  left: RemoteWorkspaceSelectionSnapshot,
  right: RemoteWorkspaceSelectionSnapshot
): boolean =>
  left.workspaceId === right.workspaceId &&
  left.deviceId === right.deviceId &&
  left.primaryAgentId === right.primaryAgentId &&
  left.primaryAgentName === right.primaryAgentName &&
  left.selectedWorkspaceId === right.selectedWorkspaceId &&
  left.headerWorkspaceId === right.headerWorkspaceId &&
  left.source === right.source;

export const useRemoteWorkspaceSelectionStore = create<RemoteWorkspaceSelectionStoreState>(set => ({
  ...DEFAULT_SELECTION,
  syncSelection: snapshot =>
    set(current => (snapshotsEqual(current, snapshot) ? current : { ...current, ...snapshot })),
}));
