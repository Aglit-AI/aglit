import fs from 'node:fs';
import path from 'node:path';
import { container } from 'tsyringe';
import { getAgentSessionPath } from '@aglit-ai/runtime-api/node/conversations/session-path-resolver';
import { readSessionConfig } from '@aglit-ai/runtime-api/node/conversations/chat-history-service';
import type { FileStorageManager } from '../core/file-storage-manager';
import { TaskService } from '../task/task-service';
import { EmployeeManagementService } from '../agent/employee-management-service';
import { ensureBenchmarkHistory } from './benchmark-history-backfill';
import { summarizeModelUsage, type ModelUsageRow } from '../task/task-session-lifecycle';

// GSD benchmark per model + reasoning effort, computed on this computer only from counters
// (never task or message text). Every field is a raw sum so the Console can add computers
// together before turning counts into rates.
export type ModelBenchmark = {
  model: string; effort: string;
  // Breakdowns the Console can regroup by: the virtual employee, and whether the chat hit a
  // system failure (failed turn, or a failed, recovered or restarted run) that is not the model's doing.
  employee_id: string; employee_name: string; interrupted: boolean;
  sessions: number; turns: number;
  timed_turns: number; working_ms: number; waiting_ms: number;
  input_tokens: number; output_tokens: number; cached_input_tokens: number;
  cost_usd?: number; cost_partial?: boolean;
  questions: number; approvals_requested: number; approvals_approved: number; approvals_rejected: number;
  tool_calls: number; tool_failures: number;
  failed_turns: number; stuck_sessions: number; model_stops: number; user_stops: number;
  todos: number; todos_completed: number; todos_cancelled: number; todos_reopened: number;
  tasks: number; tasks_completed: number; rated_good: number; rated_bad: number;
  tools: Array<{ tool: string; action?: string; calls: number; failures: number }>;
};

type Key = { employeeId: string; sessionId: string };
type BenchmarkRows = {
  sessions: Key[];
  events: Array<Key & { kind: string; count: number }>;
  usage: Array<Key & ModelUsageRow>;
  time: Array<Key & { timedTurns: number; workingMs: number; waitingMs: number }>;
  stuck: Array<{ sessionId: string; count: number }>;
  tools?: Array<Key & { tool: string; action: string | null; calls: number; failures: number }>;
};

const MAX_SESSIONS = 3000;
const MAX_GROUPS = 300;
const MAX_TOOLS_PER_GROUP = 25;
const COMPLETED_RESOLUTIONS = new Set([undefined, null, 'completed', 'merged']);
const EVENT_FIELDS: Record<string, keyof ModelBenchmark> = {
  turn: 'turns', question: 'questions', failedTurn: 'failed_turns',
  toolCall: 'tool_calls', toolFailure: 'tool_failures',
  approvalRequested: 'approvals_requested', approvalApproved: 'approvals_approved', approvalRejected: 'approvals_rejected',
  stoppedOpenTodos: 'model_stops', stoppedTurn: 'user_stops',
};

const text = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim() : undefined;

function readTodos(sessionPath: string) {
  try {
    const items = JSON.parse(fs.readFileSync(path.join(sessionPath, 'todo-list.json'), 'utf8'))?.items;
    if (!Array.isArray(items)) return undefined;
    let completed = 0, cancelled = 0, reopened = 0;
    for (const item of items) {
      if (item?.status === 'completed') completed += 1;
      // Dropping a todo because the plan changed is normal; count what the model gave up on.
      else if (item?.status === 'cancelled' && item.cancelledType !== 'no_longer_needed') cancelled += 1;
      if (item?.reopenedAt) reopened += 1;
    }
    return { total: items.length, completed, cancelled, reopened };
  } catch { return undefined; }
}

function emptyGroup(model: string, effort: string, employee_id: string, employee_name: string, interrupted: boolean): ModelBenchmark {
  return {
    model, effort, employee_id, employee_name, interrupted, sessions: 0, turns: 0, timed_turns: 0, working_ms: 0, waiting_ms: 0,
    input_tokens: 0, output_tokens: 0, cached_input_tokens: 0,
    questions: 0, approvals_requested: 0, approvals_approved: 0, approvals_rejected: 0,
    tool_calls: 0, tool_failures: 0, failed_turns: 0, stuck_sessions: 0, model_stops: 0, user_stops: 0,
    todos: 0, todos_completed: 0, todos_cancelled: 0, todos_reopened: 0,
    tasks: 0, tasks_completed: 0, rated_good: 0, rated_bad: 0, tools: [],
  };
}

export async function readModelBenchmarks(storage: FileStorageManager, since: number): Promise<{ rows: ModelBenchmark[]; history: 'running' | 'done' }> {
  const history = ensureBenchmarkHistory(storage);
  const rows = await storage.taskRuntime<BenchmarkRows>('session.lifecycle.benchmarkRows', { since });
  const id = (row: Key) => `${row.employeeId}\u0000${row.sessionId}`;
  const group = <T extends Key>(list: T[]) => {
    const byId = new Map<string, T[]>();
    for (const row of list) byId.set(id(row), [...byId.get(id(row)) ?? [], row]);
    return byId;
  };
  const events = group(rows.events), usage = group(rows.usage), toolRows = group(rows.tools ?? []);
  const toolTotals = new Map<ModelBenchmark, Map<string, { tool: string; action?: string; calls: number; failures: number }>>();
  const time = new Map(rows.time.map(row => [id(row), row] as const));
  const stuck = new Map(rows.stuck.map(row => [row.sessionId, row.count] as const));
  const [taskList, agents] = await Promise.all([
    container.resolve(TaskService).listTasks({ includeLatestRuns: false }).catch(() => []),
    container.resolve(EmployeeManagementService).getAllAgents(true).catch(() => []),
  ]);
  const tasks = new Map(taskList.map(task => [task.id, task] as const));
  const agentById = new Map(agents.map(agent => [agent.id, agent as typeof agent & { managedSource?: unknown }] as const));

  const groups = new Map<string, ModelBenchmark>();
  for (const session of rows.sessions.slice(-MAX_SESSIONS)) {
    const sessionPath = getAgentSessionPath(storage as any, session.employeeId, session.sessionId);
    const config = (readSessionConfig(sessionPath) ?? {}) as Record<string, any>;
    const settings = (config.providerSettings ?? {}) as Record<string, unknown>;
    const sessionUsage = usage.get(id(session)) ?? [];
    // The model that did most of the work; a session that switched models counts once, under it.
    const dominant = [...sessionUsage].sort((left, right) => right.outputTokens - left.outputTokens)
      .find(row => row.model)?.model;
    const model = text(dominant) ?? text(settings.chatModel) ?? 'unknown';
    // Same precedence as the chat tool: a session override; for unmanaged agents without one, the
    // session's legacy setting; then the agent's default; else the provider's own default.
    const agent = agentById.get(session.employeeId);
    const legacy = !Object.prototype.hasOwnProperty.call(config, 'reasoningEffortOverride') && !agent?.managedSource
      ? text(settings.reasoningEffort) : undefined;
    const effort = text(config.reasoningEffortOverride) ?? legacy
      ?? text((agent?.providerSettings as Record<string, unknown> | undefined)?.reasoningEffort) ?? 'default';
    const sessionEvents = events.get(id(session)) ?? [];
    const interrupted = Boolean(stuck.get(session.sessionId)) ||
      sessionEvents.some(event => event.kind === 'failedTurn' && event.count > 0);
    const key = [model, effort, session.employeeId, interrupted].join('\u0000');
    const row = groups.get(key) ?? emptyGroup(model, effort, session.employeeId,
      text(agent?.name) ?? 'Unknown employee', interrupted);
    groups.set(key, row);

    row.sessions += 1;
    const totals = summarizeModelUsage(sessionUsage);
    row.input_tokens += totals.inputTokens;
    row.output_tokens += totals.outputTokens;
    row.cached_input_tokens += totals.cachedInputTokens ?? 0;
    if (sessionUsage.length) {
      if (totals.estimatedCostUsd === null) row.cost_partial = true;
      else row.cost_usd = (row.cost_usd ?? 0) + totals.estimatedCostUsd;
    }
    for (const event of sessionEvents) {
      const field = EVENT_FIELDS[event.kind];
      if (field) (row[field] as number) += event.count;
    }
    const byTool = toolTotals.get(row) ?? new Map();
    toolTotals.set(row, byTool);
    for (const call of toolRows.get(id(session)) ?? []) {
      const toolKey = `${call.tool}\u0000${call.action ?? ''}`;
      const total = byTool.get(toolKey) ?? { tool: call.tool, ...(call.action ? { action: call.action } : {}), calls: 0, failures: 0 };
      total.calls += call.calls; total.failures += call.failures ?? 0;
      byTool.set(toolKey, total);
    }
    const timed = time.get(id(session));
    if (timed) {
      row.timed_turns += timed.timedTurns;
      row.working_ms += timed.workingMs ?? 0;
      row.waiting_ms += timed.waitingMs ?? 0;
    }
    if (stuck.get(session.sessionId)) row.stuck_sessions += 1;
    const todos = readTodos(sessionPath);
    if (todos) {
      row.todos += todos.total;
      row.todos_completed += todos.completed;
      row.todos_cancelled += todos.cancelled;
      row.todos_reopened += todos.reopened;
    }
    const task = text(config.taskId) ? tasks.get(config.taskId.trim()) : undefined;
    if (task && !task.isSystemTask) {
      row.tasks += 1;
      if (task.status === 'completed' && COMPLETED_RESOLUTIONS.has(task.resolution as any)) row.tasks_completed += 1;
      const note = typeof (task as any).resolutionNote === 'string' ? (task as any).resolutionNote : '';
      if (note.includes('Rating: good job.')) row.rated_good += 1;
      else if (note.includes('Rating: could be better.')) row.rated_bad += 1;
    }
  }
  for (const [row, byTool] of toolTotals)
    row.tools = [...byTool.values()].sort((left, right) => right.calls - left.calls).slice(0, MAX_TOOLS_PER_GROUP);
  return { history, rows: [...groups.values()]
    .map(row => row.cost_usd === undefined ? row : { ...row, cost_usd: Math.round(row.cost_usd * 100) / 100 })
    .sort((left, right) => right.sessions - left.sessions).slice(0, MAX_GROUPS) };
}
