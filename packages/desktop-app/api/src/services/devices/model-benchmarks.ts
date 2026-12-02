import fs from 'node:fs';
import { readCommitLinks, commitLinkFacts } from './benchmark-commit-links';
import path from 'node:path';
import { container } from 'tsyringe';
import { getAgentSessionPath } from '@aglit-ai/runtime-api/node/conversations/session-path-resolver';
import type { FileStorageManager } from '../core/file-storage-manager';
import { EmployeeManagementService } from '../agent/employee-management-service';
import { ensureBenchmarkHistory, readEvaluationHistory, type EvaluationQuestion, type EvaluationTurn } from './benchmark-history-backfill';
import { summarizeModelUsage, type ModelUsageRow } from '../task/task-session-lifecycle';
import type { IncidentCount } from '../chat/chat-incidents';
import { currentModelOwner } from '../provider/user-model-connections';

// GSD benchmark per model + reasoning effort, computed on this computer only from counters
// (never task or message text). Every field is a raw sum so the Console can add computers
// together before turning counts into rates.
export type ModelBenchmark = {
  model: string; effort: string;
  // Breakdowns the Console can regroup by: the virtual employee, and whether the chat hit a
  // system failure (failed turn, or a failed, recovered or restarted run) that is not the model's doing.
  employee_id: string; employee_name: string; interrupted: boolean;
  sessions: number; turns: number;
  git_measured_sessions: number; linked_commit_sessions: number; shipped_to_master_sessions: number;
  timed_turns: number; working_ms: number; waiting_ms: number;
  input_tokens: number; output_tokens: number; cached_input_tokens: number;
  cost_usd?: number; cost_partial?: boolean;
  questions: number; approvals_requested: number; approvals_approved: number; approvals_rejected: number;
  tool_calls: number; tool_failures: number;
  failed_turns: number; stuck_sessions: number; model_stops: number; user_stops: number;
  stopped_for_wrong_work: number; questions_asked: number; turn_questions_asked: number; task_questions_asked: number;
  high_severity_events: number; low_severity_events: number;
  evaluated_turns: number; evaluated_tasks: number;
  todos: number; todos_completed: number; todos_cancelled: number; todos_reopened: number;
  tasks: number; tasks_completed: number; rated_good: number; rated_bad: number;
  tools: Array<{ tool: string; action?: string; calls: number; failures: number }>;
};

/** The counters the daily GSD trend needs, per model, effort and employee, on the day each chat was last active. */
export type ModelBenchmarkDay = { day: string; model: string; effort: string; employee_id: string } & Record<DayField, number>;
const DAY_FIELDS = ['sessions', 'tasks', 'tasks_completed', 'turns', 'timed_turns', 'working_ms', 'model_stops',
  'questions', 'approvals_requested', 'tool_calls', 'tool_failures', 'stopped_for_wrong_work', 'evaluated_turns'] as const;
type DayField = typeof DAY_FIELDS[number];
const MAX_DAY_ROWS = 1000;

type Key = { employeeId: string; sessionId: string };
type BenchmarkRows = {
  sessions: Array<Key & { updatedAt?: number }>;
  events: Array<Key & { kind: string; count: number }>;
  usage: Array<Key & ModelUsageRow>;
  time: Array<Key & { timedTurns: number; workingMs: number; waitingMs: number }>;
  turnWindows: Array<Key & EvaluationTurn>;
  questionEvents: Array<Key & EvaluationQuestion>;
  stuck: Array<{ sessionId: string; count: number }>;
  tools?: Array<Key & { tool: string; action: string | null; calls: number; failures: number }>;
};

const MAX_SESSIONS = 3000;
const MAX_GROUPS = 300;
const MAX_TOOLS_PER_GROUP = 25;
const COMPLETED_RESOLUTIONS = new Set([undefined, null, 'completed', 'merged']);
// The fleet dialog asks every computer at once; one answer serves everyone who opens it within a minute.
const RESULT_TTL_MS = 60_000;
const TIMELINE_PROJECTION_CONCURRENCY = 4;
const EVENT_FIELDS: Record<string, keyof ModelBenchmark> = {
  turn: 'turns', question: 'questions', failedTurn: 'failed_turns',
  toolCall: 'tool_calls', toolFailure: 'tool_failures',
  approvalRequested: 'approvals_requested', approvalApproved: 'approvals_approved', approvalRejected: 'approvals_rejected',
  stoppedOpenTodos: 'model_stops', stoppedTurn: 'user_stops',
};

const text = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim() : undefined;
const attributedModel = (value: unknown) => {
  const model = text(value);
  return model?.toLowerCase() === 'unknown' ? undefined : model;
};

type TodoFacts = { total: number; completed: number; cancelled: number; reopened: number };
// What a chat's own files say: its model setting, effort override, linked task and todo counts.
type SessionFacts = {
  chatModel?: string; effortOverride?: string; hasOverrideKey: boolean; legacyEffort?: string; taskId?: string; todos?: TodoFacts;
  explicitStops: number[]; project?: string; thread?: string;
};
type CachedFacts = { configMtime: number; todoMtime: number; facts: SessionFacts };
const factsCache = new Map<string, CachedFacts>();

const readJson = async (file: string) => JSON.parse(await fs.promises.readFile(file, 'utf8'));
const mtimeOf = async (file: string) => (await fs.promises.stat(file).catch(() => undefined))?.mtimeMs ?? 0;

function todoFacts(items: unknown): TodoFacts | undefined {
  if (!Array.isArray(items)) return undefined;
  let completed = 0, cancelled = 0, reopened = 0;
  for (const item of items) {
    if (item?.status === 'completed') completed += 1;
    // Dropping a todo because the plan changed is normal; count what the model gave up on.
    else if (item?.status === 'cancelled' && item.cancelledType !== 'no_longer_needed') cancelled += 1;
    if (item?.reopenedAt) reopened += 1;
  }
  return { total: items.length, completed, cancelled, reopened };
}

/** Reads a chat's config and todos only when either file changed since the last read. */
async function sessionFacts(sessionPath: string): Promise<SessionFacts> {
  const configFile = path.join(sessionPath, 'session-config.json'), todoFile = path.join(sessionPath, 'todo-list.json');
  const [configMtime, todoMtime] = await Promise.all([mtimeOf(configFile), mtimeOf(todoFile)]);
  const cached = factsCache.get(sessionPath);
  if (cached && cached.configMtime === configMtime && cached.todoMtime === todoMtime) return cached.facts;
  const [config, todos] = await Promise.all([
    configMtime ? readJson(configFile).catch(() => ({})) : {},
    todoMtime ? readJson(todoFile).then(value => todoFacts(value?.items)).catch(() => undefined) : undefined,
  ]) as [Record<string, any>, TodoFacts | undefined];
  const settings = (config?.providerSettings ?? {}) as Record<string, unknown>;
  const facts: SessionFacts = {
    chatModel: attributedModel(settings.chatModel), effortOverride: text(config?.reasoningEffortOverride),
    hasOverrideKey: Object.prototype.hasOwnProperty.call(config ?? {}, 'reasoningEffortOverride'),
    legacyEffort: text(settings.reasoningEffort), taskId: text(config?.taskId), todos,
    project: text(config.project) ?? text(config.workingDirectory),
    thread: text(config.nativeCodexHistory?.threadId),
    explicitStops: (Array.isArray(config.stopAudit) ? config.stopAudit : [])
      .filter(stop => stop?.routeToolOrigin === 'chat_stop_route' && stop.explicitUserActionSource === 'stop_button')
      .map(stop => Date.parse(stop.timestamp)).filter(Number.isFinite),
  };
  factsCache.set(sessionPath, { configMtime, todoMtime, facts });
  return facts;
}

async function mapLimit<T, R>(items: T[], limit: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const index = next++; results[index] = await run(items[index]); }
  }));
  return results;
}

function emptyGroup(model: string, effort: string, employee_id: string, employee_name: string, interrupted: boolean): ModelBenchmark {
  return {
    model, effort, employee_id, employee_name, interrupted, sessions: 0, turns: 0, timed_turns: 0, working_ms: 0, waiting_ms: 0,
    input_tokens: 0, output_tokens: 0, cached_input_tokens: 0,
    questions: 0, approvals_requested: 0, approvals_approved: 0, approvals_rejected: 0,
    tool_calls: 0, tool_failures: 0, failed_turns: 0, stuck_sessions: 0, model_stops: 0, user_stops: 0,
    stopped_for_wrong_work: 0, questions_asked: 0, turn_questions_asked: 0, task_questions_asked: 0,
    high_severity_events: 0, low_severity_events: 0,
    evaluated_turns: 0, evaluated_tasks: 0,
    todos: 0, todos_completed: 0, todos_cancelled: 0, todos_reopened: 0,
    tasks: 0, tasks_completed: 0, rated_good: 0, rated_bad: 0, tools: [],
    git_measured_sessions: 0, linked_commit_sessions: 0, shipped_to_master_sessions: 0,
  };
}

type TaskFacts = { id: string; status: string | null; resolution: string | null; system: number; good: number; bad: number };
type Benchmarks = { rows: ModelBenchmark[]; days: ModelBenchmarkDay[] };
let cachedResult: { at: number; rows: Promise<Benchmarks> } | undefined;

export async function readModelBenchmarks(storage: FileStorageManager, since: number): Promise<Benchmarks & { history: 'running' | 'done' }> {
  const history = ensureBenchmarkHistory(storage);
  if (!cachedResult || Date.now() - cachedResult.at > RESULT_TTL_MS) {
    const rows = computeModelBenchmarks(storage, since);
    cachedResult = { at: Infinity, rows };
    void rows.then(
      () => { if (cachedResult?.rows === rows) cachedResult.at = Date.now(); },
      () => { if (cachedResult?.rows === rows) cachedResult = undefined; },
    );
  }
  const [benchmarks, owner] = await Promise.all([cachedResult.rows, currentModelOwner(storage).catch(() => undefined)]);
  if (!owner) return { history, ...benchmarks };
  const incidents = await storage.taskRuntime<IncidentCount[]>('session.lifecycle.incidentCounts', { ownerId: owner.ownerId, since });
  const key = (model: string, effort: string, employeeId: string) => [model, effort, employeeId].join('\u0000');
  const rows = benchmarks.rows.map(row => ({ ...row }));
  const byKey = new Map(rows.filter(row => !row.interrupted).map(row => [key(row.model, row.effort, row.employee_id), row]));
  const employeeNames = new Map(rows.map(row => [row.employee_id, row.employee_name]));
  for (const incident of incidents) {
    const groupKey = key(incident.model, incident.effort, incident.employeeId);
    let row = byKey.get(groupKey);
    if (!row) {
      row = emptyGroup(incident.model, incident.effort, incident.employeeId, employeeNames.get(incident.employeeId) ?? 'Unknown employee', false);
      rows.push(row);
      byKey.set(groupKey, row);
    }
    row[incident.severity === 'high' ? 'high_severity_events' : 'low_severity_events'] += incident.count;
  }
  return { history, ...benchmarks, rows };
}

async function computeModelBenchmarks(storage: FileStorageManager, since: number): Promise<Benchmarks> {
  const [rows, agents] = await Promise.all([
    storage.taskRuntime<BenchmarkRows>('session.lifecycle.benchmarkRows', { since }),
    container.resolve(EmployeeManagementService).getAllAgents(true).catch(() => []),
  ]);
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
  const sessions = rows.sessions.slice(-MAX_SESSIONS);
  const indexSessions = <T extends Key>(items: T[]) => {
    const bySession = new Map<string, T[]>();
    for (const item of items) {
      const key = id(item);
      const existing = bySession.get(key);
      if (existing) existing.push(item);
      else bySession.set(key, [item]);
    }
    return bySession;
  };
  const turnWindows = indexSessions(rows.turnWindows ?? []);
  const questionEvents = indexSessions(rows.questionEvents ?? []);
  const sessionEvidence = await mapLimit(sessions, TIMELINE_PROJECTION_CONCURRENCY, async session => {
    const sessionPath = getAgentSessionPath(storage as any, session.employeeId, session.sessionId);
    const fact = await sessionFacts(sessionPath);
    const evaluation = await readEvaluationHistory(sessionPath, turnWindows.get(id(session)) ?? [],
      questionEvents.get(id(session)) ?? [], fact.explicitStops, since, {
        storage, employeeId: session.employeeId, sessionId: session.sessionId,
      });
    return { fact, evaluation };
  });
  // Read each chat's selected repository once; unavailable synced folders remain unknown.
  const projects = [...new Set(sessionEvidence.map(({ fact }) => fact.project).filter((value): value is string => Boolean(value)))];
  const commitLinks = new Map(await mapLimit(projects, 4, async project => [project, await readCommitLinks(project, since)] as const));
  // Linked tasks' status and rating, read in SQL rather than loading every task.
  const taskIds = [...new Set(sessionEvidence.map(({ fact }) => fact.taskId).filter((value): value is string => Boolean(value)))];
  const tasks = new Map((taskIds.length
    ? await storage.taskRuntime<TaskFacts[]>('session.lifecycle.benchmarkTasks', { taskIds }).catch(() => [] as TaskFacts[])
    : []).map(task => [task.id, task] as const));
  const agentById = new Map(agents.map(agent => [agent.id, agent as typeof agent & { managedSource?: unknown }] as const));

  const groups = new Map<string, ModelBenchmark>();
  const days = new Map<string, ModelBenchmarkDay>();
  sessions.forEach((session, index) => {
    const { fact, evaluation } = sessionEvidence[index];
    const sessionUsage = usage.get(id(session)) ?? [];
    // The model that did most of the work; a session that switched models counts once, under it.
    const dominant = [...sessionUsage].sort((left, right) => right.outputTokens - left.outputTokens)
      .map(row => attributedModel(row.model)).find(Boolean);
    const model = dominant ?? fact.chatModel ?? 'unknown';
    // Same precedence as the chat tool: a session override; for unmanaged agents without one, the
    // session's legacy setting; then the agent's default; else the provider's own default.
    const agent = agentById.get(session.employeeId);
    const legacy = !fact.hasOverrideKey && !agent?.managedSource ? fact.legacyEffort : undefined;
    const effort = fact.effortOverride ?? legacy
      ?? text((agent?.providerSettings as Record<string, unknown> | undefined)?.reasoningEffort) ?? 'default';
    const sessionEvents = events.get(id(session)) ?? [];
    const interrupted = Boolean(stuck.get(session.sessionId)) ||
      sessionEvents.some(event => event.kind === 'failedTurn' && event.count > 0);
    const key = [model, effort, session.employeeId, interrupted].join('\u0000');
    const row = groups.get(key) ?? emptyGroup(model, effort, session.employeeId,
      text(agent?.name) ?? 'Unknown employee', interrupted);
    groups.set(key, row);
    const before = { ...row };

    row.sessions += 1;
    const commits = commitLinkFacts(fact.project ? commitLinks.get(fact.project) : undefined, session.sessionId, fact.thread);
    if (commits) {
      row.git_measured_sessions += 1;
      if (commits.linked) row.linked_commit_sessions += 1;
      if (commits.shipped) row.shipped_to_master_sessions += 1;
    }
    row.stopped_for_wrong_work += evaluation.stoppedForWrongWork;
    row.questions_asked += evaluation.questionsAsked;
    row.turn_questions_asked += evaluation.questionsInEvaluatedTurns;
    row.evaluated_turns += evaluation.evaluatedTurns;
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
    const todos = fact.todos;
    if (todos) {
      row.todos += todos.total;
      row.todos_completed += todos.completed;
      row.todos_cancelled += todos.cancelled;
      row.todos_reopened += todos.reopened;
    }
    const task = fact.taskId ? tasks.get(fact.taskId) : undefined;
    if (task && !task.system) {
      row.tasks += 1;
      if (evaluation.evaluatedTurns || evaluation.questionsAsked) {
        row.evaluated_tasks += 1;
        row.task_questions_asked += evaluation.questionsAsked;
      }
      if (task.status === 'completed' && COMPLETED_RESOLUTIONS.has(task.resolution)) row.tasks_completed += 1;
      if (task.good) row.rated_good += 1;
      else if (task.bad) row.rated_bad += 1;
    }
    // The daily trend leaves out chats a system failure interrupted, as the comparison does.
    if (!interrupted && session.updatedAt) {
      const day = new Date(session.updatedAt).toLocaleDateString('en-CA');
      const dayKey = [day, model, effort, session.employeeId].join('\u0000');
      const daily = days.get(dayKey) ?? Object.assign({ day, model, effort, employee_id: session.employeeId },
        Object.fromEntries(DAY_FIELDS.map(field => [field, 0]))) as unknown as ModelBenchmarkDay;
      for (const field of DAY_FIELDS) daily[field] += (row[field] as number) - (before[field] as number);
      days.set(dayKey, daily);
    }
  });
  for (const [row, byTool] of toolTotals)
    row.tools = [...byTool.values()].sort((left, right) => right.calls - left.calls).slice(0, MAX_TOOLS_PER_GROUP);
  return {
    rows: [...groups.values()]
      .map(row => row.cost_usd === undefined ? row : { ...row, cost_usd: Math.round(row.cost_usd * 100) / 100 })
      .sort((left, right) => right.sessions - left.sessions).slice(0, MAX_GROUPS),
    days: [...days.values()].sort((left, right) => right.day.localeCompare(left.day) || right.sessions - left.sessions).slice(0, MAX_DAY_ROWS),
  };
}
