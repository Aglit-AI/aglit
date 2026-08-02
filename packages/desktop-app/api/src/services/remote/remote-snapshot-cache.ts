const REMOTE_SNAPSHOT_MAX_AGE_MS = 6 * 60 * 60 * 1000;
const REMOTE_SNAPSHOT_MAX_TASKS = 500;
const REMOTE_SNAPSHOT_MAX_TEXT_LENGTH = 500;

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const boundedText = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const normalized = value.trim();
  if (!normalized) return undefined;
  return normalized.length <= REMOTE_SNAPSHOT_MAX_TEXT_LENGTH
    ? normalized
    : `${normalized.slice(0, REMOTE_SNAPSHOT_MAX_TEXT_LENGTH - 1)}…`;
};

const compactObject = (value: unknown, allowedKeys: readonly string[]): Record<string, unknown> => {
  const record = asRecord(value);
  if (!record) return {};
  return Object.fromEntries(
    allowedKeys.flatMap(key => (record[key] === undefined ? [] : [[key, record[key]]]))
  );
};

const compactRepairMonitor = (value: unknown): Record<string, unknown> | undefined => {
  const monitor = asRecord(value);
  if (!monitor) return undefined;

  const provider = compactObject(monitor.provider, [
    'name',
    'inputTokens',
    'outputTokens',
    'totalTokens',
    'quotaUsedPercent',
    'quotaWindow',
    'quotaResetAt',
    'quotaSource',
    'quotaStatus',
  ]);
  const resources = compactObject(monitor.resources, [
    'cpuPercent',
    'memoryPercent',
    'diskPercent',
    'aglitCpuPercent',
    'aglitMemoryBytes',
  ]);
  const progress = compactObject(monitor.progress, ['completed', 'total', 'percent']);

  return {
    ...compactObject(monitor, ['sampledAt', 'severity']),
    ...(Object.keys(provider).length > 0 ? { provider } : {}),
    ...(Object.keys(resources).length > 0 ? { resources } : {}),
    ...(Object.keys(progress).length > 0 ? { progress } : {}),
    ...(Array.isArray(monitor.warnings)
      ? {
          warnings: monitor.warnings
            .map(boundedText)
            .filter((warning): warning is string => Boolean(warning))
            .slice(0, 10),
        }
      : {}),
    ...(boundedText(monitor.summary) ? { summary: boundedText(monitor.summary) } : {}),
  };
};

const compactTask = (value: unknown): Record<string, unknown> | null => {
  const task = asRecord(value);
  if (!task || typeof task.id !== 'string') return null;
  const repairMonitor = compactRepairMonitor(task.repairMonitor);
  return {
    ...compactObject(task, [
      'id',
      'name',
      'status',
      'priority',
      'ticketId',
      'ticketNumber',
      'workspaceId',
      'source',
      'chatSessionId',
      'latestRunChatSessionId',
      'lastRunAt',
      'nextRunAt',
      'createdAt',
      'updatedAt',
      'latestRunStatus',
      'latestRunStartedAt',
      'latestRunFinishedAt',
      'recentPreviewLatestKind',
      'recentPreviewLatestIsReasoning',
      'recentPreviewFramePath',
    ]),
    ...(boundedText(task.description) ? { description: boundedText(task.description) } : {}),
    ...(boundedText(task.latestRunSummary)
      ? { latestRunSummary: boundedText(task.latestRunSummary) }
      : {}),
    ...(boundedText(task.recentPreviewLatestMessage)
      ? { recentPreviewLatestMessage: boundedText(task.recentPreviewLatestMessage) }
      : {}),
    ...(boundedText(task.recentPreviewFirstMessage)
      ? { recentPreviewFirstMessage: boundedText(task.recentPreviewFirstMessage) }
      : {}),
    ...(boundedText(task.repairMonitorSummary)
      ? { repairMonitorSummary: boundedText(task.repairMonitorSummary) }
      : {}),
    ...(Array.isArray(task.categories)
      ? { categories: task.categories.filter(item => typeof item === 'string').slice(0, 20) }
      : {}),
    ...(asRecord(task.preview)
      ? {
          preview: compactObject(task.preview, [
            'kind',
            'title',
            'subtitle',
            'source',
            'imageUrl',
            'iconUrl',
            'mediaType',
          ]),
        }
      : {}),
    ...(asRecord(task.todoSummary) ? { todoSummary: task.todoSummary } : {}),
    ...(repairMonitor ? { repairMonitor } : {}),
  };
};

export function compactRemoteSnapshot(
  kind: unknown,
  snapshot: Record<string, unknown>,
  savedAt: number
): Record<string, unknown> {
  if (kind !== 'taskboard' || !Array.isArray(snapshot.tasks)) {
    return { ...snapshot, savedAt };
  }
  return {
    savedAt,
    tasks: snapshot.tasks
      .slice(0, REMOTE_SNAPSHOT_MAX_TASKS)
      .map(compactTask)
      .filter((task): task is Record<string, unknown> => Boolean(task)),
  };
}
export function isRemoteSnapshotFresh(savedAt: unknown, now = Date.now()): savedAt is number {
  return (
    typeof savedAt === 'number' &&
    Number.isFinite(savedAt) &&
    savedAt <= now + 60_000 &&
    now - savedAt <= REMOTE_SNAPSHOT_MAX_AGE_MS
  );
}
