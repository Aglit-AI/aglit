import { container } from 'tsyringe';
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
};

export const USD_PER_MILLION_TOKENS: ReadonlyMap<string, readonly [number, number, number]> = new Map([
  ['gpt-6.2-sol', [2, 0.10, 10]],
  ['gpt-6.1-sol', [2, 0.10, 10]],
  ['gpt-5.4', [2.50, 0.25, 15]],
  ['gpt-5.4-mini', [0.75, 0.075, 4.50]],
  ['gpt-5.4-nano', [0.20, 0.02, 1.25]],
  ['gpt-5.3-codex', [1.75, 0.175, 14]],
  ['gpt-5.2-codex', [1.75, 0.175, 14]],
]);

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
    if (row.model) models.push(row.model);
    if (row.providerCostUsd != null) {
      estimatedCostUsd += row.providerCostUsd;
      continue;
    }
    const rates = row.model ? USD_PER_MILLION_TOKENS.get(row.model) : undefined;
    if (!rates) {
      costEstimateComplete = false;
      continue;
    }
    const cached = Math.min(row.inputTokens, row.cachedInputTokens ?? 0);
    estimatedCostUsd += ((row.inputTokens - cached) * rates[0] + cached * rates[1] + row.outputTokens * rates[2]) / 1_000_000;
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
