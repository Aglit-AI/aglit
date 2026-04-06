export interface RemoteWorkspaceAuthQueryOptions {
  workspaceId?: string | null;
  deviceId?: string | null;
  sessionId?: string | null;
}

export const buildRemoteWorkspaceAuthQuery = ({
  workspaceId,
  deviceId,
  sessionId,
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

  return query;
};
