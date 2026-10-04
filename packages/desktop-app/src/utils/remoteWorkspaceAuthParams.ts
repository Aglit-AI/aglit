export interface RemoteDeviceAuthQueryOptions {
  deviceId?: string | null;
  workspaceId?: string | null;
  loginToken?: string | null;
}

export const buildRemoteDeviceAuthQuery = ({
  deviceId,
  workspaceId,
  loginToken,
}: RemoteDeviceAuthQueryOptions): Record<string, string> => {
  const query: Record<string, string> = {};

  if (typeof deviceId === 'string' && deviceId.trim().length > 0) {
    query.deviceId = deviceId.trim();
  }
  if (typeof workspaceId === 'string' && workspaceId.trim().length > 0) {
    query.workspaceId = workspaceId.trim();
  }
  if (typeof loginToken === 'string' && loginToken.trim().length > 0) {
    query.loginToken = loginToken.trim();
  }

  return query;
};
