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
