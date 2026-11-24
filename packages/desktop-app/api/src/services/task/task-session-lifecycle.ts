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
  cachedInputTokens: number | null;
}): Promise<boolean> {
  return container.resolve<FileStorageManager>('StorageManager').taskRuntime<boolean>(
    'session.lifecycle.modelUsage', input,
  );
}

type ModelUsageRow = {
  model: string | null; inputTokens: number; outputTokens: number; cachedInputTokens: number | null;
};

const USD_PER_MILLION_TOKENS: ReadonlyMap<string, readonly [number, number, number]> = new Map([
  ['gpt-5.4', [2.50, 0.25, 15]],
  ['gpt-5.4-mini', [0.75, 0.075, 4.50]],
  ['gpt-5.4-nano', [0.20, 0.02, 1.25]],
  ['gpt-5.3-codex', [1.75, 0.175, 14]],
  ['gpt-5.2-codex', [1.75, 0.175, 14]],
]);

export async function readModelUsage(scope: { employeeId: string; sessionId: string } | { taskId: string } | { runId: string }) {
  const key = 'sessionId' in scope ? 'session' : 'taskId' in scope ? 'task' : 'run';
  const rows = await container.resolve<FileStorageManager>('StorageManager').taskRuntime<ModelUsageRow[]>(
    `session.lifecycle.${key}ModelUsage`, scope,
  );
  if (!rows.length) return undefined;
  let inputTokens = 0;
  let outputTokens = 0;
  let cachedInputTokens: number | null = null;
  let estimatedCostUsd = 0;
  let costEstimateComplete = true;
  const models: string[] = [];
  for (const row of rows) {
    inputTokens += row.inputTokens;
    outputTokens += row.outputTokens;
    if (row.cachedInputTokens !== null) cachedInputTokens = (cachedInputTokens ?? 0) + row.cachedInputTokens;
    if (row.model) models.push(row.model);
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
