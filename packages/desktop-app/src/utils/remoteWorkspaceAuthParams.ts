export interface RemoteWorkspaceAuthQueryOptions {
  workspaceId?: string | null;
  deviceId?: string | null;
  sessionId?: string | null;
  loginToken?: string | null;
  apiKey?: string | null;
}

export const buildRemoteWorkspaceAuthQuery = ({
  workspaceId,
  deviceId,
  sessionId,
  loginToken,
  apiKey,
}: RemoteWorkspaceAuthQueryOptions): Record<string, string> => {
  const query: Record<string, string> = {};

  if (typeof workspaceId === 'string' && workspaceId.trim().length > 0) {
    query.workspaceId = workspaceId.trim();
  }
  if (typeof deviceId === 'string' && deviceId.trim().length > 0) {
    query.deviceId = deviceId.trim();
  }
  if (typeof sessionId === 'string' && sessionId.trim().length > 0) {
    query.sessionId = sessionId.trim();
  }
  if (typeof loginToken === 'string' && loginToken.trim().length > 0) {
    query.loginToken = loginToken.trim();
  }
  if (typeof apiKey === 'string' && apiKey.trim().length > 0) {
    query.apiKey = apiKey.trim();
  }

  return query;
};
