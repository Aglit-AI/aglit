export interface RemoteRuntimeState {
  enabled: boolean;
  apiBasePath: string;
  apiBaseUrl: string;
  chatBaseUrl: string;
  deviceId: string | null;
  workspaceId: string | null;
  mobileEmbed: boolean;
}

const state: RemoteRuntimeState = {
  enabled: false,
  apiBasePath: '/api',
  apiBaseUrl: 'http://localhost:49117/api',
  chatBaseUrl: 'http://localhost:49117',
  deviceId: null,
  workspaceId: null,
  mobileEmbed: false,
};

export const getRemoteRuntime = (): RemoteRuntimeState => state;
export const setRemoteRuntime = (next: Partial<RemoteRuntimeState>): void => {
  Object.assign(state, next);
};
export const clearRemoteRuntime = (): void => {
  Object.assign(state, {
    enabled: false,
    apiBasePath: '/api',
    apiBaseUrl: 'http://localhost:49117/api',
    chatBaseUrl: 'http://localhost:49117',
    deviceId: null,
    workspaceId: null,
    mobileEmbed: false,
  });
};
export const hasRemoteWorkspaceContext = (): boolean => Boolean(state.workspaceId);
export const isRemoteRuntime = (): boolean => state.enabled;
export const isUserRemoteRuntime = (): boolean => false;
export const resolveRemoteRuntimeApiBaseUrl = (): string => state.apiBaseUrl;
