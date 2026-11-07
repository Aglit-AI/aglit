import { create } from 'zustand';

export type RemoteEmployeeSelectionSnapshot = {
  deviceId: string | null;
  primaryEmployeeId: string | null;
  primaryAgentName: string | null;
  source: 'route' | 'scope' | 'unknown';
};

type RemoteEmployeeSelectionStoreState = RemoteEmployeeSelectionSnapshot & {
  syncSelection: (snapshot: RemoteEmployeeSelectionSnapshot) => void;
};

const DEFAULT_SELECTION: RemoteEmployeeSelectionSnapshot = {
  deviceId: null,
  primaryEmployeeId: null,
  primaryAgentName: null,
  source: 'unknown',
};

const snapshotsEqual = (
  left: RemoteEmployeeSelectionSnapshot,
  right: RemoteEmployeeSelectionSnapshot
): boolean =>
  left.deviceId === right.deviceId &&
  left.primaryEmployeeId === right.primaryEmployeeId &&
  left.primaryAgentName === right.primaryAgentName &&
  left.source === right.source;

export const useRemoteEmployeeSelectionStore = create<RemoteEmployeeSelectionStoreState>(set => ({
  ...DEFAULT_SELECTION,
  syncSelection: snapshot =>
    set(current => (snapshotsEqual(current, snapshot) ? current : { ...current, ...snapshot })),
}));
