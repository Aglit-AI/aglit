export type AgentCacheScope =
  | readonly ['local']
  | readonly ['remote', authEpoch: number, deviceId: string, workspaceId: string];

export const buildAgentCacheScope = (options: {
  remoteEnabled: boolean;
  authEpoch: number;
  deviceId?: string | null;
  workspaceId?: string | null;
}): AgentCacheScope =>
  options.remoteEnabled
    ? [
        'remote',
        options.authEpoch,
        options.deviceId?.trim() || 'unknown-device',
        options.workspaceId?.trim() || 'unknown-workspace',
      ]
    : ['local'];

export const buildAgentListQueryKey = (scope: AgentCacheScope, filters?: string) =>
  ['agents', 'list', ...scope, ...(filters ? [{ filters }] : [])] as const;

export const buildAgentScopedDetailQueryKey = (id: string, scope: AgentCacheScope) =>
  ['agents', 'detail', id, ...scope] as const;

export const buildWorkspaceReferencesCacheKey = (options: {
  remoteEnabled: boolean;
  authEpoch: number;
  deviceId?: string | null;
  workspaceId?: string | null;
  includeAllRemoteReferences: boolean;
  sourceMode: string;
}): string =>
  JSON.stringify({
    surface: options.remoteEnabled ? 'remote' : 'local',
    authEpoch: options.remoteEnabled ? options.authEpoch : 0,
    deviceId: options.remoteEnabled ? options.deviceId?.trim() || null : null,
    workspaceId: options.workspaceId?.trim() || null,
    includeAllRemoteReferences: options.includeAllRemoteReferences,
    sourceMode: options.sourceMode,
  });
