import { create } from 'zustand';

import type { CompanyEmailLoginSuccessPayload } from '../components/CompanyEmailLoginDialog';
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
  showShell: boolean;
  initialView: View;
  remoteAuthenticated: boolean;
  remoteAuthResolved: boolean;
  remoteRuntimeAuthReady: boolean;
  remoteAccountLabel: string | null;
  remoteAccountSecondaryLabel: string | null;
  onRemoteAccountLogout: (() => void | Promise<void>) | null;
  remoteHeaderDevices: RemoteHeaderDeviceOption[];
  remoteHeaderSelectedDeviceId: string | null;
  onRefreshRemoteHeaderDevices: (() => void | Promise<void>) | null;
  onRetry: (() => void) | null;
  retryLabel: string;
  onSelectRemoteHeaderDevice: ((deviceId: string) => void) | null;
  onDeleteRemoteHeaderDevice: ((deviceId: string) => void | Promise<void>) | null;
  onSelectRemoteHeaderWorkspace: ((workspaceId: string) => void) | null;
  onSelectRemoteHeaderDeviceWorkspace: ((deviceId: string, workspaceId: string) => void) | null;
  shouldShowMobileAppHint: boolean;
  onDownloadClick: ((platform: 'ios' | 'android') => void) | null;
  showLoginDialog: boolean;
  onLoginSuccess: ((payload?: CompanyEmailLoginSuccessPayload) => void) | null;
  onTwoFactorComplete: (() => void) | null;
  error: string | null;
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
  showShell: true,
  initialView: 'new-chat',
  remoteAuthenticated: false,
  remoteAuthResolved: false,
  remoteRuntimeAuthReady: false,
  remoteAccountLabel: null,
  remoteAccountSecondaryLabel: null,
  onRemoteAccountLogout: null,
  remoteHeaderDevices: [],
  remoteHeaderSelectedDeviceId: null,
  onRefreshRemoteHeaderDevices: null,
  onRetry: null,
  retryLabel: 'Retry connection',
  onSelectRemoteHeaderDevice: null,
  onDeleteRemoteHeaderDevice: null,
  onSelectRemoteHeaderWorkspace: null,
  onSelectRemoteHeaderDeviceWorkspace: null,
  shouldShowMobileAppHint: false,
  onDownloadClick: null,
  showLoginDialog: false,
  onLoginSuccess: null,
  onTwoFactorComplete: null,
  error: null,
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
