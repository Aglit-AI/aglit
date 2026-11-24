import type { RemoteSurfaceAuthDiagnostic } from '../utils/remoteSurfaceAuthApi';
import { create } from 'zustand';

import type { RemoteHeaderDeviceOption } from '../components/aglit/RemoteDeviceSelector';
import type { View } from './pageStore';

export type RemoteBootstrapStatus =
  | 'booting'
  | 'needs_email'
  | 'needs_2fa'
  | 'error'
  | 'authenticated';

type RemoteBootstrapStoreState = {
  status: RemoteBootstrapStatus;
  pendingDeviceApprovalId: string | null;
  initialView: View;
  remoteRuntimeAuthReady: boolean;
  remoteAccountLabel: string | null;
  onRemoteAccountLogout: (() => void | Promise<void>) | null;
  remoteHeaderDevices: RemoteHeaderDeviceOption[];
  remoteHeaderSelectedDeviceId: string | null;
  onRefreshRemoteHeaderDevices: (() => void | Promise<void>) | null;
  onRetry: (() => void) | null;
  retryLabel: string;
  onSelectRemoteHeaderDevice: ((deviceId: string) => void) | null;
  onDeleteRemoteHeaderDevice: ((deviceId: string) => void | Promise<void>) | null;
  onTwoFactorComplete: (() => void) | null;
  error: string | null;
  connectionFailure: RemoteSurfaceAuthDiagnostic | null;
  setBootstrapState: (
    patch: Partial<Omit<RemoteBootstrapStoreState, 'setBootstrapState' | 'resetBootstrapState'>>
  ) => void;
  resetBootstrapState: () => void;
};

const DEFAULT_REMOTE_BOOTSTRAP_STATE: Omit<
  RemoteBootstrapStoreState,
  'setBootstrapState' | 'resetBootstrapState'
> = {
  status: 'booting',
  pendingDeviceApprovalId: null,
  initialView: 'new-chat',
  remoteRuntimeAuthReady: false,
  remoteAccountLabel: null,
  onRemoteAccountLogout: null,
  remoteHeaderDevices: [],
  remoteHeaderSelectedDeviceId: null,
  onRefreshRemoteHeaderDevices: null,
  onRetry: null,
  retryLabel: 'Retry connection',
  onSelectRemoteHeaderDevice: null,
  onDeleteRemoteHeaderDevice: null,
  onTwoFactorComplete: null,
  error: null,
  connectionFailure: null,
};

export const useRemoteBootstrapStore = create<RemoteBootstrapStoreState>(set => ({
  ...DEFAULT_REMOTE_BOOTSTRAP_STATE,
  setBootstrapState: patch =>
    set(current => ({
      ...current,
      ...patch,
    })),
  resetBootstrapState: () => set(DEFAULT_REMOTE_BOOTSTRAP_STATE),
}));
