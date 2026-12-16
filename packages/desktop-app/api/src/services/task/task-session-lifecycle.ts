import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { employeeStoragePath } from '@aglit-ai/runtime-api/node/identity/installed-employee-identity';
import { container } from 'tsyringe';
import { PathManager } from '../../utils/path-manager';
import { recoverCodexUsage } from './recover-codex-usage';
import type { FileStorageManager } from '../core/file-storage-manager';

export type TaskSessionLifecycle = {
  employee_id: string; session_id: string; turn_id: string; source: string;
  state: 'running' | 'awaiting_input' | 'completed' | 'failed' | 'stopped' | 'cancelled';
  started_at: number; updated_at: number;
};

export function taskSessionLifecycle<T>(action: 'get' | 'begin' | 'input' | 'set', input: {
  employeeId: string; sessionId: string; turnId?: string; source?: string;
  state?: string; requestId?: string; pending?: boolean; now?: number;
}): Promise<T> {
  return container.resolve<FileStorageManager>('StorageManager').taskRuntime<T>(
    `session.lifecycle.${action}`, input
  );
}

// Only the selected local native thread owns the source session's durable turn.
export async function withLatestTurnFailures<T extends Array<{
  employeeId: string; id: string; sessionContext?: object;
}>>(conversations: T): Promise<T[number][]> {
  const scopes = conversations.map(chat => {
    const ctx = chat.sessionContext as Record<string, unknown> | undefined;
    if (ctx?.nativeHistoryForeignProfile === true || ctx?.nativeSelected === false) return null;
    const sessionId = ctx?.nativeSelected === true && typeof ctx.nativeSourceSessionId === 'string'
      ? ctx.nativeSourceSessionId : chat.id;
    return { employeeId: chat.employeeId, sessionId };
  });
  const localScopes = scopes.filter((scope): scope is NonNullable<typeof scope> => scope !== null);
  if (!localScopes.length) return conversations;
  const storage = container.resolve<FileStorageManager>('StorageManager');
  const failed = await storage.taskRuntime<Array<{ employeeId: string; sessionId: string }>>(
    'session.lifecycle.failedTurnScopes', { scopes: localScopes }
  );
  const key = (scope: { employeeId: string; sessionId: string }) => JSON.stringify([scope.employeeId, scope.sessionId]);
  const failedKeys = new Set(failed.map(key));
  return conversations.map((chat, index) => {
    const scope = scopes[index];
    return scope && failedKeys.has(key(scope))
      ? { ...chat, sessionContext: { ...chat.sessionContext, latestTurnFailed: true } } : chat;
  });
}

export function recordSessionModelUsage(input: {
  employeeId: string; sessionId: string; threadId: string; turnId: string;
  model: string | null; cumulativeTokens: number; inputTokens: number; outputTokens: number;
  cachedInputTokens: number | null; providerCostUsd?: number | null;
}): Promise<boolean> {
  return container.resolve<FileStorageManager>('StorageManager').taskRuntime<boolean>(
    'session.lifecycle.modelUsage', input,
  );
}

export type ModelUsageRow = {
  model: string | null; inputTokens: number; outputTokens: number; cachedInputTokens: number | null;
  providerCostUsd?: number | null;
  longContext?: number;
};

// Standard USD per million [input, cached input, output]. https://developers.openai.com/api/docs/pricing/
export const USD_PER_MILLION_TOKENS: ReadonlyMap<string, readonly [number, number, number]> = new Map([
  // https://docs.x.ai/developers/models/grok-4.7 (and 4.5, 4.6)
  ['grok-4.5', [2, 0.30, 6]],
  ['grok-4.6', [2, 0.50, 6]],
  ['grok-4.7', [2, 0.50, 6]],
  // https://platform.claude.com/docs/en/about-claude/pricing
  // Only a fallback for historical events without a provider charge.
  ['claude-opus-5-5', [4, 0.20, 20]],
  ['gpt-6.3-astra', [8, 0.40, 40]],
  ['gpt-6.2-astra', [8, 0.40, 40]],
  ['gpt-6.2-sol', [2, 0.10, 10]],
  ['gpt-6.1-sol', [2, 0.10, 10]],
  ['gpt-6.1-terra', [1, 0.05, 5]],
  ['gpt-6-astra', [10, 1, 50]],
  ['gpt-6-sol', [2, 0.20, 10]],
  ['gpt-6-luna', [0.10, 0.01, 0.50]],
  ['gpt-5.6-sol', [5, 0.50, 30]],
  ['gpt-5.6-terra', [2, 0.20, 12]],
  ['gpt-5.6-luna', [0.20, 0.02, 1.20]],
  ['gpt-5.5', [5, 0.50, 30]],
  ['gpt-5.4', [2.50, 0.25, 15]],
  ['gpt-5.4-mini', [0.75, 0.075, 4.50]],
  ['gpt-5.4-nano', [0.20, 0.02, 1.25]],
  ['gpt-5.3-codex', [1.75, 0.175, 14]],
  ['gpt-5.2-codex', [1.75, 0.175, 14]],
  ['gpt-5.2', [1.75, 0.175, 14]],
  ['gpt-5.1-codex-max', [1.25, 0.125, 10]],
  ['gpt-5.1-codex', [1.25, 0.125, 10]],
  ['gpt-5.1-codex-mini', [0.25, 0.025, 2]],
  ['gpt-5.1', [1.25, 0.125, 10]],
  ['gpt-4.1', [2, 0.50, 8]],
  ['gpt-4.1-mini', [0.40, 0.10, 1.60]],
  ['gpt-4o', [2.50, 1.25, 10]],
  ['gpt-4o-mini', [0.15, 0.075, 0.60]],
]);

function modelRates(model: string) {
  const id = model.trim().toLowerCase().replace(/^(?:openai|codex)\//, '').replace(/\s+/g, '-');
  return USD_PER_MILLION_TOKENS.get(id.replace(/-\d{4}-\d{2}-\d{2}$/, ''));
}

export function summarizeModelUsage(rows: ModelUsageRow[]) {
  let inputTokens = 0;
  let outputTokens = 0;
  let cachedInputTokens: number | null = null;
  let estimatedCostUsd = 0;
  let costEstimateComplete = rows.length > 0;
  const models: string[] = [];
  for (const row of rows) {
    inputTokens += row.inputTokens;
    outputTokens += row.outputTokens;
    if (row.cachedInputTokens !== null) cachedInputTokens = (cachedInputTokens ?? 0) + row.cachedInputTokens;
    if (row.model && !models.includes(row.model)) models.push(row.model);
    if (row.providerCostUsd != null) {
      estimatedCostUsd += row.providerCostUsd;
      continue;
    }
    const rates = row.model ? modelRates(row.model) : undefined;
    if (!rates) {
      costEstimateComplete = false;
      continue;
    }
    const cached = Math.min(row.inputTokens, row.cachedInputTokens ?? 0);
    const multiplier = row.longContext ? 2 : 1;
    estimatedCostUsd += multiplier *
      ((row.inputTokens - cached) * rates[0] + cached * rates[1] + row.outputTokens * rates[2]) / 1_000_000;
  }
  return { inputTokens, outputTokens, cachedInputTokens, estimatedCostUsd: costEstimateComplete ? estimatedCostUsd : null, models };
}

export type TaskUsageSource = { taskId: string; employeeId?: string; sessionId?: string };

export async function readTaskListCardFacts(tasks: TaskUsageSource[], scope?: {
  ownerId: string;
  projects: { teamId: string; projectId: string }[];
}) {
  type Row = { taskId: string; runDurationMs: number | null; highSeverity: number; lowSeverity: number; reviewRating: 'good' | 'poor' | null };
  const rows = tasks.length
    ? await container.resolve<FileStorageManager>('StorageManager').taskRuntime<Row[]>(
        'session.lifecycle.taskListCardFacts', { tasks, scope },
      )
    : [];
  return new Map(rows.map(({ taskId, runDurationMs, highSeverity, lowSeverity, reviewRating }) => [taskId, {
    runDurationMs,
    reviewRating,
    incidentSeverities: [...(highSeverity ? ['high'] : []), ...(lowSeverity ? ['low'] : [])],
  }]));
}
const checked = new Map<string, number>();
const pending = new Map<string, Required<TaskUsageSource>>();
let draining = false;

// Serialize disk reads outside the storage worker and never block board pagination.
function scheduleMissingUsage(tasks: TaskUsageSource[], grouped: Map<string, ModelUsageRow[]>) {
  const now = Date.now();
  for (const { taskId, employeeId, sessionId } of tasks) {
    if (!employeeId || !sessionId || grouped.has(taskId) || pending.size >= 2048) continue;
    const key = JSON.stringify([taskId, employeeId, sessionId]);
    if ((checked.get(key) ?? 0) > now) continue;
    pending.set(key, { taskId, employeeId, sessionId });
  }
  if (draining || !pending.size) return;
  draining = true;
  void drainMissingUsage().catch(error => console.warn('[Task usage] Recovery failed', error))
    .finally(() => { draining = false; });
}

async function drainMissingUsage() {
  const deviceId = getLocalSessionDeviceId();
  if (!deviceId) return;
  const storage = container.resolve<FileStorageManager>('StorageManager');
  for (const [key, chat] of pending) {
    pending.delete(key);
    checked.set(key, Date.now() + 3_600_000);
    if (checked.size > 4096) checked.delete(checked.keys().next().value!);
    try {
      const directory = employeeStoragePath(PathManager.getUserDataPath(), chat.employeeId, 'sessions', chat.sessionId);
      const rows = await recoverCodexUsage(directory, chat, deviceId);
      if (rows.length) {
        await storage.taskRuntime('session.lifecycle.recoverModelUsage', { ...chat, rows });
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.warn('[Task usage] Cannot recover task', chat.taskId, (error as Error).name);
      }
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}

export async function readTaskListModelUsage(tasks: TaskUsageSource[]) {
  const grouped = new Map<string, ModelUsageRow[]>();
  if (tasks.length) {
    const rows = await container.resolve<FileStorageManager>('StorageManager').taskRuntime<Array<ModelUsageRow & { taskId: string }>>(
      'session.lifecycle.taskListModelUsage', { tasks },
    );
    for (const row of rows) {
      const taskRows = grouped.get(row.taskId);
      if (taskRows) taskRows.push(row);
      else grouped.set(row.taskId, [row]);
    }
  }
  scheduleMissingUsage(tasks, grouped);
  return new Map(Array.from(grouped, ([taskId, rows]) => [taskId, summarizeModelUsage(rows)] as const));
}

export async function readModelUsage(scope: { employeeId: string; sessionId: string } | { taskId: string; chat?: { employeeId: string; sessionId: string } } | { runId: string }) {
  const key = 'sessionId' in scope ? 'session' : 'taskId' in scope ? 'task' : 'run';
  const storage = container.resolve<FileStorageManager>('StorageManager');
  const [rows, eventRows] = await Promise.all([
    storage.taskRuntime<ModelUsageRow[]>(`session.lifecycle.${key}ModelUsage`, scope),
    storage.taskRuntime<Array<{ kind: string; count: number }>>(
      `session.lifecycle.${key}EventUsage`, 'taskId' in scope ? { taskId: scope.taskId } : scope,
    ),
  ]);
  if (!rows.length && !eventRows.length) return undefined;
  const eventCounts = new Map(eventRows.map(({ kind, count }) => [kind, count]));
  return {
    ...summarizeModelUsage(rows),
    ...(eventRows.length ? {
      turns: eventCounts.get('turn') ?? 0,
      questions: eventCounts.get('question') ?? 0,
      failedTurns: eventCounts.get('failedTurn') ?? 0,
      stuckIncidents: eventCounts.get('stuckIncidents') ?? 0,
      toolCalls: eventCounts.get('toolCall') ?? 0,
      failedToolCalls: eventCounts.get('toolFailure') ?? 0,
      approvalsRequested: eventCounts.get('approvalRequested') ?? 0,
      approvalsApproved: eventCounts.get('approvalApproved') ?? 0,
      approvalsRejected: eventCounts.get('approvalRejected') ?? 0,
    } : {}),
  };
}
