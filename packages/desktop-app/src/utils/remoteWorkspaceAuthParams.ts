export interface RemoteWorkspaceAuthQueryOptions {
  workspaceId?: string | null;
  deviceId?: string | null;
  sessionId?: string | null;
  loginToken?: string | null;
  apiKey?: string | null;
  publicChatSessionId?: string | null;
  sessionOwnerToken?: string | null;
  auditToken?: string | null;
}

export const buildRemoteWorkspaceAuthQuery = ({
  workspaceId,
  deviceId,
  sessionId,
  loginToken,
  apiKey,
  publicChatSessionId,
  sessionOwnerToken,
  auditToken,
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
  if (typeof publicChatSessionId === 'string' && publicChatSessionId.trim().length > 0) {
    query.publicChatSessionId = publicChatSessionId.trim();
  }
  if (typeof sessionOwnerToken === 'string' && sessionOwnerToken.trim().length > 0) {
    query.sessionOwnerToken = sessionOwnerToken.trim();
  }
  if (typeof auditToken === 'string' && auditToken.trim().length > 0) {
    query.auditToken = auditToken.trim();
  }

  return query;
};
