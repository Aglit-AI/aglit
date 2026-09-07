import type { ComputerMetricsSnapshot, Task } from '@aglit-ai/types';

const DEFAULT_TOKEN_WARNING_THRESHOLD = 100_000;
const CPU_WARNING_PERCENT = 85;
const MEMORY_WARNING_PERCENT = 90;
const DISK_WARNING_PERCENT = 85;
const QUOTA_WARNING_PERCENT = 80;
const QUOTA_CRITICAL_PERCENT = 95;
const RESOURCE_SAMPLE_TTL_MS = 30_000;
const PROVIDER_QUOTA_TTL_MS = 2 * 60_000;
const MAX_SESSION_USAGE_ENTRIES = 256;

type Severity = 'ok' | 'warning' | 'critical';

type ProviderUsageState = {
  provider: string;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  quotaUsedPercent: number | null;
  quotaWindow: string | null;
  quotaExhausted: boolean;
  updatedAtMs: number;
  warningFingerprint: string | null;
};

type ProviderQuotaState = {
  usedPercent: number;
  window: string;
  resetAt: string | null;
  updatedAtMs: number;
};

export type DelegatedRepairProviderQuotaWindow = {
  label: string;
  usedPercent: number | null;
  resetAt?: string | null;
};

export type DelegatedRepairMonitorSnapshot = {
  sampledAt: string;
  severity: Severity;
  provider: {
    name: string;
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    quotaUsedPercent: number | null;
    quotaWindow: string | null;
    quotaResetAt: string | null;
    quotaSource: 'event' | 'provider-status' | null;
    quotaStatus: 'ok' | 'warning' | 'critical' | 'exhausted' | 'unknown';
  };
  resources: {
    cpuPercent: number | null;
    memoryPercent: number | null;
    diskPercent: number | null;
    aglitCpuPercent: number | null;
    aglitMemoryBytes: number | null;
  };
  progress: {
    completed: number;
    total: number;
    percent: number | null;
  };
  warnings: string[];
  summary: string;
};

export type ProviderUsageWarning = {
  fingerprint: string;
  severity: Exclude<Severity, 'ok'>;
  message: string;
};

const usageBySessionId = new Map<string, ProviderUsageState>();
const quotaByProvider = new Map<string, ProviderQuotaState>();
let cachedResourceMetrics: ComputerMetricsSnapshot | null = null;
let cachedResourceMetricsAtMs = 0;

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const asFiniteNumber = (value: unknown): number | null => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number.parseFloat(value.replace(/,/g, ''));
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
};

const readNumber = (
  records: Array<Record<string, unknown> | null>,
  keys: string[]
): number | null => {
  for (const record of records) {
    if (!record) continue;
    for (const key of keys) {
      const value = asFiniteNumber(record[key]);
      if (value !== null) return value;
    }
  }
  return null;
};

const clampPercent = (value: number | null): number | null =>
  value === null ? null : Math.max(0, Math.min(100, value));

const normalizeProvider = (provider: string): string => provider.trim().toLowerCase();

export const recordDelegatedRepairProviderQuota = (
  provider: string,
  windows: DelegatedRepairProviderQuotaWindow[]
): void => {
  const normalizedProvider = normalizeProvider(provider);
  if (!normalizedProvider) return;
  const selected = windows.reduce<ProviderQuotaState | null>((current, window) => {
    const usedPercent = clampPercent(asFiniteNumber(window.usedPercent));
    if (usedPercent === null || !window.label.trim()) return current;
    if (current && current.usedPercent >= usedPercent) return current;
    return {
      usedPercent,
      window: window.label.trim(),
      resetAt:
        typeof window.resetAt === 'string' && window.resetAt.trim() ? window.resetAt.trim() : null,
      updatedAtMs: Date.now(),
    };
  }, null);
  if (selected) quotaByProvider.set(normalizedProvider, selected);
};

const readProviderQuota = (provider: string): ProviderQuotaState | null => {
  const normalizedProvider = normalizeProvider(provider);
  const quota = quotaByProvider.get(normalizedProvider);
  if (!quota) return null;
  if (Date.now() - quota.updatedAtMs >= PROVIDER_QUOTA_TTL_MS) {
    quotaByProvider.delete(normalizedProvider);
    return null;
  }
  return quota;
};

const getTokenWarningThreshold = (): number => {
  const configured = Number.parseInt(process.env.AGLIT_REPAIR_TASK_TOKEN_WARNING || '', 10);
  return Number.isFinite(configured) && configured > 0
    ? configured
    : DEFAULT_TOKEN_WARNING_THRESHOLD;
};

const trimUsageEntries = (): void => {
  if (usageBySessionId.size <= MAX_SESSION_USAGE_ENTRIES) return;
  const oldest = [...usageBySessionId.entries()]
    .sort(([, left], [, right]) => left.updatedAtMs - right.updatedAtMs)
    .slice(0, usageBySessionId.size - MAX_SESSION_USAGE_ENTRIES);
  for (const [sessionId] of oldest) usageBySessionId.delete(sessionId);
};

const findQuotaWindow = (
  event: Record<string, unknown>
): { usedPercent: number | null; label: string | null } => {
  const payload = asRecord(event.payload);
  const usage = asRecord(event.usage) ?? asRecord(payload?.usage);
  const rateLimits =
    asRecord(event.rate_limits) ??
    asRecord(event.rateLimits) ??
    asRecord(payload?.rate_limits) ??
    asRecord(payload?.rateLimits) ??
    asRecord(usage?.rate_limits) ??
    asRecord(usage?.rateLimits);
  const primary =
    asRecord(rateLimits?.primary) ??
    asRecord(rateLimits?.primary_window) ??
    asRecord(rateLimits?.primaryWindow) ??
    asRecord(rateLimits?.five_hour) ??
    asRecord(rateLimits?.fiveHour);
  const secondary =
    asRecord(rateLimits?.secondary) ??
    asRecord(rateLimits?.secondary_window) ??
    asRecord(rateLimits?.secondaryWindow) ??
    asRecord(rateLimits?.weekly);
  const windowLabel = (window: Record<string, unknown> | null, fallback: string): string => {
    const minutes = readNumber([window], ['window_minutes', 'windowMinutes']);
    if (minutes === null || minutes <= 0) return fallback;
    if (minutes === 10080) return 'weekly';
    return minutes % 60 === 0 ? `${minutes / 60} hour` : `${minutes} minute`;
  };
  const candidates: Array<{ window: Record<string, unknown> | null; label: string }> = [
    { window: primary, label: windowLabel(primary, '5 hour') },
    { window: secondary, label: windowLabel(secondary, 'weekly') },
    { window: rateLimits, label: 'provider' },
  ];
  let selected: { usedPercent: number | null; label: string | null } = {
    usedPercent: null,
    label: null,
  };
  for (const candidate of candidates) {
    const usedPercent = clampPercent(
      readNumber([candidate.window], ['used_percent', 'usedPercent', 'averageUsedPercent'])
    );
    if (
      usedPercent !== null &&
      (selected.usedPercent === null || usedPercent > selected.usedPercent)
    ) {
      selected = { usedPercent, label: candidate.label };
    }
  }
  return selected;
};

const formatTokens = (value: number): string =>
  value >= 1_000_000
    ? `${(value / 1_000_000).toFixed(1)}m`
    : value >= 1_000
      ? `${(value / 1_000).toFixed(1)}k`
      : String(Math.max(0, Math.round(value)));

const formatPercent = (value: number | null): string =>
  value === null ? 'n/a' : `${Math.round(value)}%`;

const parseTodoProgress = (task: Task): DelegatedRepairMonitorSnapshot['progress'] => {
  const taskRecord = task as Record<string, unknown>;
  const todoSummary = asRecord(taskRecord.todoSummary);
  const completed = Math.max(0, Math.round(asFiniteNumber(todoSummary?.completed) ?? 0));
  const total = Math.max(0, Math.round(asFiniteNumber(todoSummary?.total) ?? 0));
  return {
    completed,
    total,
    percent: total > 0 ? Math.round((completed / total) * 100) : null,
  };
};

const resolveRepairTaskText = (task: Task): string => {
  const record = task as Record<string, unknown>;
  const categories = Array.isArray(record.categories) ? record.categories.join(' ') : '';
  return [task.name, task.description, record.title, record.objective, categories]
    .filter(value => typeof value === 'string')
    .join(' ')
    .toLowerCase();
};

export const isDelegatedRepairTask = (task: Task): boolean => {
  const record = task as Record<string, unknown>;
  const sessionId =
    typeof record.latestRunChatSessionId === 'string'
      ? record.latestRunChatSessionId.trim()
      : typeof record.chatSessionId === 'string'
        ? record.chatSessionId.trim()
        : '';
  if (!sessionId) return false;
  const status = typeof task.status === 'string' ? task.status.toLowerCase() : '';
  if (status === 'completed' || status === 'paused') return false;
  return /\b(repair|fix|regression|incident|p0|mobile|stream|deploy|runtime)\b/.test(
    resolveRepairTaskText(task)
  );
};

export const recordDelegatedRepairProviderEvent = (
  sessionId: string,
  provider: string,
  rawEvent: unknown
): ProviderUsageWarning | null => {
  const event = asRecord(rawEvent);
  if (!sessionId || !event) return null;
  const payload = asRecord(event.payload);
  const usage = asRecord(event.usage) ?? asRecord(payload?.usage);
  const totalUsage =
    asRecord(usage?.total_token_usage) ??
    asRecord(usage?.totalTokenUsage) ??
    asRecord(payload?.total_token_usage) ??
    asRecord(payload?.totalTokenUsage);
  const turnUsage =
    asRecord(usage?.last_token_usage) ??
    asRecord(usage?.lastTokenUsage) ??
    asRecord(payload?.last_token_usage) ??
    asRecord(payload?.lastTokenUsage) ??
    usage;
  const records = [totalUsage, turnUsage, usage, payload, event];
  const inputTokens = readNumber(records, [
    'input_tokens',
    'inputTokens',
    'prompt_tokens',
    'promptTokens',
  ]);
  const outputTokens = readNumber(records, [
    'output_tokens',
    'outputTokens',
    'completion_tokens',
    'completionTokens',
  ]);
  const explicitTotal = readNumber(records, ['total_tokens', 'totalTokens']);
  const observedTotal =
    explicitTotal ??
    (inputTokens !== null || outputTokens !== null
      ? (inputTokens ?? 0) + (outputTokens ?? 0)
      : null);
  const quota = findQuotaWindow(event);
  if (observedTotal === null && quota.usedPercent === null) return null;

  const previous = usageBySessionId.get(sessionId);
  const usesCumulativeTotals = totalUsage !== null || explicitTotal !== null;
  const next: ProviderUsageState = {
    provider,
    inputTokens:
      inputTokens === null
        ? (previous?.inputTokens ?? 0)
        : usesCumulativeTotals
          ? inputTokens
          : (previous?.inputTokens ?? 0) + inputTokens,
    outputTokens:
      outputTokens === null
        ? (previous?.outputTokens ?? 0)
        : usesCumulativeTotals
          ? outputTokens
          : (previous?.outputTokens ?? 0) + outputTokens,
    totalTokens:
      observedTotal === null
        ? (previous?.totalTokens ?? 0)
        : usesCumulativeTotals
          ? observedTotal
          : (previous?.totalTokens ?? 0) + observedTotal,
    quotaUsedPercent: quota.usedPercent ?? previous?.quotaUsedPercent ?? null,
    quotaWindow: quota.label ?? previous?.quotaWindow ?? null,
    quotaExhausted: previous?.quotaExhausted ?? false,
    updatedAtMs: Date.now(),
    warningFingerprint: previous?.warningFingerprint ?? null,
  };
  usageBySessionId.set(sessionId, next);
  trimUsageEntries();

  const tokenWarning = next.totalTokens >= getTokenWarningThreshold();
  const quotaWarning = (next.quotaUsedPercent ?? 0) >= QUOTA_WARNING_PERCENT;
  if (!tokenWarning && !quotaWarning) return null;
  const severity: ProviderUsageWarning['severity'] =
    (next.quotaUsedPercent ?? 0) >= QUOTA_CRITICAL_PERCENT ? 'critical' : 'warning';
  const fingerprint = `${severity}:${tokenWarning ? 'tokens' : ''}:${quotaWarning ? Math.floor((next.quotaUsedPercent ?? 0) / 5) : ''}`;
  if (next.warningFingerprint === fingerprint) return null;
  next.warningFingerprint = fingerprint;
  const quotaMessage =
    next.quotaUsedPercent === null
      ? 'quota availability unknown'
      : `${next.quotaWindow ?? 'provider'} quota ${Math.round(next.quotaUsedPercent)}% used`;
  return {
    fingerprint,
    severity,
    message: `Codex repair monitor: ${formatTokens(next.totalTokens)} tokens used; ${quotaMessage}.`,
  };
};

export const recordDelegatedRepairQuotaFailure = (sessionId: string, provider: string): void => {
  if (!sessionId) return;
  const previous = usageBySessionId.get(sessionId);
  usageBySessionId.set(sessionId, {
    provider,
    inputTokens: previous?.inputTokens ?? 0,
    outputTokens: previous?.outputTokens ?? 0,
    totalTokens: previous?.totalTokens ?? 0,
    quotaUsedPercent: 100,
    quotaWindow: previous?.quotaWindow ?? 'provider',
    quotaExhausted: true,
    updatedAtMs: Date.now(),
    warningFingerprint: 'critical:quota-exhausted',
  });
  trimUsageEntries();
};

const readCachedResources = (
  getMetrics: () => ComputerMetricsSnapshot
): ComputerMetricsSnapshot => {
  const now = Date.now();
  if (!cachedResourceMetrics || now - cachedResourceMetricsAtMs >= RESOURCE_SAMPLE_TTL_MS) {
    cachedResourceMetrics = getMetrics();
    cachedResourceMetricsAtMs = now;
  }
  return cachedResourceMetrics;
};

export const buildDelegatedRepairMonitorSnapshot = (args: {
  task: Task;
  sessionId: string;
  getMetrics: () => ComputerMetricsSnapshot;
}): DelegatedRepairMonitorSnapshot => {
  const usage = usageBySessionId.get(args.sessionId);
  const providerQuota = readProviderQuota(usage?.provider ?? 'codex');
  const metrics = readCachedResources(args.getMetrics);
  const eventQuotaUsedPercent = usage?.quotaUsedPercent ?? null;
  const useProviderQuota =
    providerQuota !== null &&
    (eventQuotaUsedPercent === null || providerQuota.updatedAtMs > (usage?.updatedAtMs ?? 0));
  const quotaUsedPercent = useProviderQuota ? providerQuota.usedPercent : eventQuotaUsedPercent;
  const quotaWindow = useProviderQuota ? providerQuota.window : (usage?.quotaWindow ?? null);
  const quotaResetAt = useProviderQuota ? providerQuota.resetAt : null;
  const quotaSource = useProviderQuota
    ? 'provider-status'
    : eventQuotaUsedPercent !== null
      ? 'event'
      : null;
  const progress = parseTodoProgress(args.task);
  const warnings: string[] = [];
  const cpuPercent = metrics.system.cpuPercent;
  const memoryPercent = metrics.system.memoryPercent;
  const diskPercent = metrics.system.diskPercent;
  if ((cpuPercent ?? 0) >= CPU_WARNING_PERCENT) warnings.push(`CPU ${formatPercent(cpuPercent)}`);
  if ((memoryPercent ?? 0) >= MEMORY_WARNING_PERCENT)
    warnings.push(`memory ${formatPercent(memoryPercent)}`);
  if ((diskPercent ?? 0) >= DISK_WARNING_PERCENT)
    warnings.push(`disk ${formatPercent(diskPercent)}`);
  if ((usage?.totalTokens ?? 0) >= getTokenWarningThreshold())
    warnings.push(`${formatTokens(usage?.totalTokens ?? 0)} tokens`);
  if ((quotaUsedPercent ?? 0) >= QUOTA_WARNING_PERCENT)
    warnings.push(`${quotaWindow ?? 'provider'} quota ${formatPercent(quotaUsedPercent)}`);
  if (usage?.quotaExhausted) warnings.push('provider quota exhausted');

  const severity: Severity =
    usage?.quotaExhausted || (quotaUsedPercent ?? 0) >= QUOTA_CRITICAL_PERCENT
      ? 'critical'
      : warnings.length > 0
        ? 'warning'
        : 'ok';
  const quotaStatus: DelegatedRepairMonitorSnapshot['provider']['quotaStatus'] =
    usage?.quotaExhausted
      ? 'exhausted'
      : quotaUsedPercent === null
        ? 'unknown'
        : quotaUsedPercent >= QUOTA_CRITICAL_PERCENT
          ? 'critical'
          : quotaUsedPercent >= QUOTA_WARNING_PERCENT
            ? 'warning'
            : 'ok';
  const progressLabel = progress.total > 0 ? `${progress.completed}/${progress.total}` : 'n/a';
  const summary = [
    `${usage?.provider ?? 'Codex'} ${formatTokens(usage?.totalTokens ?? 0)} tokens`,
    `${quotaWindow ?? 'model'} quota ${formatPercent(quotaUsedPercent)}`,
    `CPU ${formatPercent(cpuPercent)}`,
    `memory ${formatPercent(memoryPercent)}`,
    `disk ${formatPercent(diskPercent)}`,
    `progress ${progressLabel}`,
  ].join(' · ');

  return {
    sampledAt: metrics.capturedAt,
    severity,
    provider: {
      name: usage?.provider ?? 'codex',
      inputTokens: usage?.inputTokens ?? 0,
      outputTokens: usage?.outputTokens ?? 0,
      totalTokens: usage?.totalTokens ?? 0,
      quotaUsedPercent,
      quotaWindow,
      quotaResetAt,
      quotaSource,
      quotaStatus,
    },
    resources: {
      cpuPercent,
      memoryPercent,
      diskPercent,
      aglitCpuPercent: metrics.aglit.cpuPercent,
      aglitMemoryBytes: metrics.aglit.memoryUsedBytes,
    },
    progress,
    warnings,
    summary,
  };
};

export const resetDelegatedRepairMonitorForTests = (): void => {
  usageBySessionId.clear();
  quotaByProvider.clear();
  cachedResourceMetrics = null;
  cachedResourceMetricsAtMs = 0;
};
