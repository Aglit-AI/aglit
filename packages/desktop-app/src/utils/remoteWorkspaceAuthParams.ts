export interface RemoteWorkspaceAuthQueryOptions {
  workspaceId?: string | null;
  deviceId?: string | null;
  loginToken?: string | null;
}

export const buildRemoteWorkspaceAuthQuery = ({
  workspaceId,
  deviceId,
  loginToken,
}: RemoteWorkspaceAuthQueryOptions): Record<string, string> => {
  const query: Record<string, string> = {};

  if (typeof workspaceId === 'string' && workspaceId.trim().length > 0) {
    query.workspaceId = workspaceId.trim();
  }
  if (typeof deviceId === 'string' && deviceId.trim().length > 0) {
    query.deviceId = deviceId.trim();
  }
  if (typeof loginToken === 'string' && loginToken.trim().length > 0) {
    query.loginToken = loginToken.trim();
  }

  return query;
};
