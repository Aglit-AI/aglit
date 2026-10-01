export const taskKeys = {
  all: ['tasks'] as const,
  listPrefix: () => [...taskKeys.all, 'list'] as const,
  list: (workspaceId?: string | null, agentId?: string | null, deviceId?: string | null) =>
    workspaceId && workspaceId.trim().length > 0
      ? ([
          ...taskKeys.all,
          'list',
          workspaceId.trim(),
          agentId?.trim() || 'any-agent',
          deviceId?.trim() || 'any-device',
        ] as const)
      : ([
          ...taskKeys.all,
          'list',
          agentId?.trim() || 'any-agent',
          deviceId?.trim() || 'any-device',
        ] as const),
  detail: (taskId: string) => [...taskKeys.all, 'detail', taskId] as const,
  runs: (taskId: string) => [...taskKeys.all, 'runs', taskId] as const,
  runDetail: (taskId: string, runId: string) => [...taskKeys.runs(taskId), runId] as const,
};
export const toTimestamp = (value: unknown): number => {
  if (typeof value !== 'string') {
    return 0;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
};
