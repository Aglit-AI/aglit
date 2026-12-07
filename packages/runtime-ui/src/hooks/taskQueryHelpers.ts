import type { components } from '@aglit-ai/types/generated/desktop-api-types';
import { isEmployeeConnectionError } from '../utils/employeeConnectionError';

export const taskKeys = {
  all: ['tasks'] as const,
  listPrefix: () => [...taskKeys.all, 'list'] as const,
  list: (employeeId?: string | null, deviceId?: string | null) =>
       ([
          ...taskKeys.all,
          'list',
          employeeId?.trim() || 'any-agent',
          deviceId?.trim() || 'any-device',
        ] as const),
  detail: (taskId: string) => [...taskKeys.all, 'detail', taskId] as const,
  runs: (taskId: string) => [...taskKeys.all, 'runs', taskId] as const,
  runDetail: (taskId: string, runId: string) => [...taskKeys.runs(taskId), runId] as const,
};
export const isTransientTaskLoadError = (error: unknown): boolean => {
  const message = error instanceof Error ? error.message : String(error);
  if (/\bagent unavailable\b/i.test(message)) return false;
  if (error instanceof Error && 'httpStatus' in error && typeof error.httpStatus === 'number') {
    return [408, 429, 500, 502, 503, 504].includes(error.httpStatus);
  }
  if (/unauthorized|forbidden|authentication|permission|access denied|\b(?:401|403)\b/i.test(message))
    return false;
  return /timeout|timed out|network|failed to fetch|fetch failed|load failed|\b(?:408|429|500|502|503|504)\b|(?:tunnel|service|device)[ _-]+(?:unreachable|unavailable)|temporarily unavailable/i.test(message);
};

export const taskLoadError = (
  result: { error?: string; httpStatus?: number; code?: string },
  fallback: string
): Error => Object.assign(new Error(result.error || fallback), {
  httpStatus: result.httpStatus,
  ...(result.code ? { code: result.code } : {}),
});

export const shouldRetryTaskList = (failureCount: number, error: unknown): boolean =>
  failureCount < 2 && isTransientTaskLoadError(error);

// Quick retries cover a blip. A computer that is restarting for an update, or briefly
// off the relay, takes longer: keep rechecking that scope instead of leaving it failed
// until someone presses Retry. A computer that wants pairing is rechecked slowly; the
// request still goes through normal device authentication and grants nothing.
const TASK_LOAD_RECHECK_MS = 15_000;
const TASK_LOAD_PAIRING_RECHECK_MS = 60_000;
export const taskLoadRecheckInterval = (
  query: { state: { status: string; error: unknown } }
): number | false => {
  const { status, error } = query.state;
  if (status !== 'error') return false;
  if (isTransientTaskLoadError(error)) return TASK_LOAD_RECHECK_MS;
  if (!isEmployeeConnectionError(error)) return false;
  // Only a computer that asks to be paired is rechecked slowly. A bare 401/403 is usually the
  // remote session still being established, which settles within seconds.
  const { code, message } = (error ?? {}) as { code?: string; message?: string };
  const pairing = ['device_pairing_required', 'MOBILE_DEVICE_VERIFICATION_REQUIRED'].includes(code ?? '') ||
    /\b(?:pair|verify|connect) this computer\b/i.test(message ?? '');
  return pairing ? TASK_LOAD_PAIRING_RECHECK_MS : TASK_LOAD_RECHECK_MS;
};

export const taskLoadRecovery = {
  retry: shouldRetryTaskList,
  retryDelay: (attempt: number) => Math.min(1000 * 2 ** attempt, 4000),
  refetchInterval: taskLoadRecheckInterval,
};

export const toTimestamp = (value: unknown): number => {
  if (typeof value !== 'string') {
    return 0;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

type Task = components['schemas']['Task'];
const getTaskActivityTime = (task: Task): number => {
  const lastRunAt = toTimestamp(task.lastRunAt);
  if (lastRunAt > 0) return lastRunAt;
  return Math.max(toTimestamp(task.updatedAt), toTimestamp(task.createdAt));
};
export const sortTasksByActivity = (tasks: Task[]): Task[] =>
  [...tasks].sort((a, b) => {
    const activityDelta = getTaskActivityTime(b) - getTaskActivityTime(a);
    if (activityDelta !== 0) return activityDelta;
    return a.id.localeCompare(b.id);
  });
