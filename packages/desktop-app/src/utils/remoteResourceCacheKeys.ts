export type AgentCacheScope =
  | readonly ['local']
  | readonly ['remote', authEpoch: number, deviceId: string];

export const buildAgentCacheScope = (options: {
  remoteEnabled: boolean;
  authEpoch: number;
  deviceId?: string | null;
}): AgentCacheScope =>
  options.remoteEnabled
    ? [
        'remote',
        options.authEpoch,
        options.deviceId?.trim() || 'unknown-device',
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
  includeAllRemoteReferences: boolean;
  sourceMode: string;
}): string =>
  JSON.stringify({
    surface: options.remoteEnabled ? 'remote' : 'local',
    authEpoch: options.remoteEnabled ? options.authEpoch : 0,
    deviceId: options.remoteEnabled ? options.deviceId?.trim() || null : null,
    includeAllRemoteReferences: options.includeAllRemoteReferences,
    sourceMode: options.sourceMode,
  });
