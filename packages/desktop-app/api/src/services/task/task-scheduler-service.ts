import { randomUUID } from 'crypto';
import { inject, singleton } from 'tsyringe';

import {
  DEFAULT_WORKFLOW_CONTEXT_ENV,
  Task,
  TaskActionNode,
  TaskActionNodeBase,
  TaskRunDetail,
  TaskRunLogEntry,
  TaskSequenceEdge,
  TaskTrigger,
  TimeBasedTrigger,
} from '@aglit-ai/types';

import { ToolsProviderService } from '../tool/tools-provider-service';
import { TaskService } from './task-service';

type WorkflowContext = {
  taskId: string;
  taskName: string;
  runId: string;
  triggeredAt: string;
  trigger: TaskTrigger[];
  triggerSource: 'time' | 'webhook' | 'manual';
  event?: WebhookEvent;
  results: Record<string, unknown>;
  nodes: Record<
    string,
    {
      id: string;
      type: string;
      startedAt: string;
      finishedAt?: string;
      status: 'pending' | 'succeeded' | 'failed';
      result?: unknown;
      error?: string;
      metadata?: Record<string, unknown>;
    }
  >;
  logs: TaskRunLogEntry[];
};

type WebhookEvent = {
  eventType: string;
  payload: unknown;
  headers: Record<string, string>;
  receivedAt: string;
};

type ConditionOutcome = 'true' | 'false' | 'default';

interface NodeExecutionResult {
  status: 'succeeded' | 'failed';
  outcome?: ConditionOutcome;
  result?: unknown;
  error?: Error;
}

const MS_PER_MINUTE = 60_000;
const CRON_FIELDS = 5;

class TaskCancelledError extends Error {
  constructor(taskId: string) {
    super(`Task ${taskId} was cancelled.`);
    this.name = 'TaskCancelledError';
  }
}

function parseInteger(value: string): number | null {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : null;
}

function getTimezoneOffset(date: Date, timeZone: string): number {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const parts = dtf.formatToParts(date);
  const data: Record<string, number> = {};
  for (const part of parts) {
    if (part.type !== 'literal') {
      data[part.type] = Number.parseInt(part.value, 10);
    }
  }
  const asUTC = Date.UTC(
    data.year,
    (data.month ?? 1) - 1,
    data.day ?? 1,
    data.hour ?? 0,
    data.minute ?? 0,
    data.second ?? 0
  );

  return asUTC - date.getTime();
}

function zonedDateTimeToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timeZone: string
): Date {
  const naiveUtc = new Date(Date.UTC(year, month - 1, day, hour, minute, 0, 0));
  const offset = getTimezoneOffset(naiveUtc, timeZone);
  return new Date(naiveUtc.getTime() - offset);
}

interface ZonedDateParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  weekday: number;
}

function getZonedDateParts(date: Date, timeZone: string): ZonedDateParts {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    weekday: 'short',
  });
  const parts = dtf.formatToParts(date);
  const data: Partial<Record<string, number | string>> = {};
  for (const part of parts) {
    if (part.type === 'literal') {
      continue;
    }
    data[part.type] = part.type === 'weekday' ? part.value : Number.parseInt(part.value, 10);
  }

  const weekdayLookup: Record<string, number> = {
    sun: 0,
    mon: 1,
    tue: 2,
    wed: 3,
    thu: 4,
    fri: 5,
    sat: 6,
  };

  const weekdayRaw = typeof data.weekday === 'string' ? data.weekday.toLowerCase().slice(0, 3) : '';
  const weekday = weekdayLookup[weekdayRaw] ?? 0;

  return {
    year: Number(data.year ?? date.getUTCFullYear()),
    month: Number(data.month ?? date.getUTCMonth() + 1),
    day: Number(data.day ?? date.getUTCDate()),
    hour: Number(data.hour ?? date.getUTCHours()),
    minute: Number(data.minute ?? date.getUTCMinutes()),
    second: Number(data.second ?? date.getUTCSeconds()),
    weekday,
  };
}

function normalizeCronField(field: string): string[] {
  return field
    .split(',')
    .map(token => token.trim())
    .filter(Boolean);
}

function getValueAtPath(source: unknown, path?: string | null): unknown {
  if (!path) {
    return source;
  }

  const segments = path
    .split('.')
    .map(part => part.trim())
    .filter(Boolean);
  let current: any = source;
  for (const segment of segments) {
    if (current == null) {
      return undefined;
    }
    current = current[segment as keyof typeof current];
  }
  return current;
}

function resolveTemplateValue(path: string, context: WorkflowContext): unknown {
  const normalized = path.trim();
  if (normalized.length === 0) {
    return '';
  }

  if (normalized.startsWith('workflow.')) {
    const workflowContext = {
      taskId: context.taskId,
      taskName: context.taskName,
      runId: context.runId,
      triggeredAt: context.triggeredAt,
      trigger: context.trigger,
      triggerSource: context.triggerSource,
      event: context.event,
      results: context.results,
    };
    return getValueAtPath(workflowContext, normalized.slice('workflow.'.length));
  }

  if (normalized.startsWith('results.')) {
    return getValueAtPath(context.results, normalized.slice('results.'.length));
  }

  if (normalized.startsWith('webhook.')) {
    const webhook = context.results.webhook;
    return getValueAtPath(webhook, normalized.slice('webhook.'.length));
  }

  return getValueAtPath(context.results, normalized);
}

function resolveTemplateString(value: string, context: WorkflowContext): string {
  return value.replace(/\{\{\s*([^}]+?)\s*\}\}/g, (_match, raw) => {
    const resolved = resolveTemplateValue(String(raw), context);
    if (resolved === undefined || resolved === null) {
      return '';
    }
    if (typeof resolved === 'object') {
      return JSON.stringify(resolved);
    }
    return String(resolved);
  });
}

function resolveToolArguments(value: unknown, context: WorkflowContext): unknown {
  if (typeof value === 'string') {
    return resolveTemplateString(value, context);
  }

  if (Array.isArray(value)) {
    return value.map(item => resolveToolArguments(item, context));
  }

  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>);
    return entries.reduce<Record<string, unknown>>((acc, [key, entryValue]) => {
      acc[key] = resolveToolArguments(entryValue, context);
      return acc;
    }, {});
  }

  return value;
}

function matchesCronField(value: number, field: string): boolean {
  if (field === '*') {
    return true;
  }

  const tokens = normalizeCronField(field);
  for (const token of tokens) {
    if (token.includes('/')) {
      const [base, stepRaw] = token.split('/');
      const step = parseInteger(stepRaw);
      if (!step || step <= 0) {
        continue;
      }
      if (base === '*') {
        if (value % step === 0) {
          return true;
        }
        continue;
      }
      const baseValue = parseInteger(base);
      if (baseValue !== null && (value - baseValue) % step === 0 && value >= baseValue) {
        return true;
      }
      continue;
    }

    if (token.includes('-')) {
      const [startRaw, endRaw] = token.split('-');
      const start = parseInteger(startRaw);
      const end = parseInteger(endRaw);
      if (start !== null && end !== null && value >= start && value <= end) {
        return true;
      }
      continue;
    }

    const exact = parseInteger(token);
    if (exact !== null && exact === value) {
      return true;
    }
  }

  return false;
}

function matchesCronExpression(expression: string, parts: ZonedDateParts): boolean {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== CRON_FIELDS) {
    return false;
  }

  const [minuteField, hourField, domField, monthField, dowField] = fields;

  return (
    matchesCronField(parts.minute, minuteField) &&
    matchesCronField(parts.hour, hourField) &&
    matchesCronField(parts.day, domField) &&
    matchesCronField(parts.month, monthField) &&
    matchesCronField(parts.weekday, dowField === '7' ? '0' : dowField)
  );
}

function parseTimeOfDay(value: string): { hour: number; minute: number } | null {
  const match = /^(\d{2}):(\d{2})$/.exec(value.trim());
  if (!match) {
    return null;
  }
  const hour = Number.parseInt(match[1], 10);
  const minute = Number.parseInt(match[2], 10);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    return null;
  }
  return { hour, minute };
}

function computeEarliestTriggerTime(trigger: TimeBasedTrigger): Date | null {
  const time = parseTimeOfDay(trigger.timeOfDay);
  if (!time) {
    return null;
  }
  const [year, month, day] = trigger.startDate.split('-').map(part => Number.parseInt(part, 10));
  if (!year || !month || !day) {
    return null;
  }

  try {
    return zonedDateTimeToUtc(year, month, day, time.hour, time.minute, trigger.timezone);
  } catch (error) {
    console.warn('⚠️ [TaskScheduler] Failed to compute earliest trigger time:', error);
    return null;
  }
}

function getTimeTrigger(triggers: TaskTrigger[] | null | undefined): TimeBasedTrigger | null {
  if (!Array.isArray(triggers)) {
    return null;
  }
  const match = triggers.find(trigger => trigger.type === 'time');
  return (match as TimeBasedTrigger) ?? null;
}

function matchesWebhookTrigger(triggers: TaskTrigger[] | null | undefined, event: WebhookEvent): boolean {
  if (!Array.isArray(triggers)) {
    return false;
  }
  return triggers.some(trigger => {
    if (trigger.type !== 'webhook') {
      return false;
    }
    const webhookTrigger = trigger as { eventType?: string };
    if (!webhookTrigger.eventType || webhookTrigger.eventType !== event.eventType) {
      return false;
    }
    return true;
  });
}

function computeNextRunForDaily(trigger: TimeBasedTrigger, from: Date): Date | null {
  const at = parseTimeOfDay(trigger.timeOfDay);
  if (!at) {
    return null;
  }

  const parts = getZonedDateParts(from, trigger.timezone);
  let candidate = zonedDateTimeToUtc(
    parts.year,
    parts.month,
    parts.day,
    at.hour,
    at.minute,
    trigger.timezone
  );

  const earliest = computeEarliestTriggerTime(trigger);
  if (earliest && candidate < earliest) {
    candidate = earliest;
  }

  if (candidate > from) {
    return candidate;
  }

  // Move forward one day in the target timezone
  const nextDayBase = new Date(candidate.getTime() + 24 * 60 * 60 * 1000);
  const nextParts = getZonedDateParts(nextDayBase, trigger.timezone);
  return zonedDateTimeToUtc(
    nextParts.year,
    nextParts.month,
    nextParts.day,
    at.hour,
    at.minute,
    trigger.timezone
  );
}

function computeNextRunForWeekly(trigger: TimeBasedTrigger, from: Date): Date | null {
  if (!trigger.daysOfWeek || trigger.daysOfWeek.length === 0) {
    return null;
  }
  const at = parseTimeOfDay(trigger.timeOfDay);
  if (!at) {
    return null;
  }

  const uniqueDays = Array.from(new Set(trigger.daysOfWeek)).map(day => (day === 7 ? 0 : day));
  uniqueDays.sort((a, b) => a - b);

  const earliest = computeEarliestTriggerTime(trigger);
  let candidate = earliest && earliest > from ? earliest : from;

  for (let i = 0; i < 14; i += 1) {
    const parts = getZonedDateParts(candidate, trigger.timezone);
    for (const targetDay of uniqueDays) {
      if (parts.weekday > targetDay) {
        continue;
      }

      const dayDelta = targetDay - parts.weekday;
      const base = new Date(candidate.getTime() + dayDelta * 24 * 60 * 60 * 1000);
      const baseParts = getZonedDateParts(base, trigger.timezone);
      const potential = zonedDateTimeToUtc(
        baseParts.year,
        baseParts.month,
        baseParts.day,
        at.hour,
        at.minute,
        trigger.timezone
      );

      if (potential > from && (!earliest || potential >= earliest)) {
        return potential;
      }
    }

    candidate = new Date(candidate.getTime() + 7 * 24 * 60 * 60 * 1000);
  }

  return null;
}

function computeNextRunForMonthly(trigger: TimeBasedTrigger, from: Date): Date | null {
  const at = parseTimeOfDay(trigger.timeOfDay);
  if (!at) {
    return null;
  }

  const earliest = computeEarliestTriggerTime(trigger);
  if (earliest && earliest > from) {
    return earliest;
  }

  const startParts = trigger.startDate.split('-').map(token => Number.parseInt(token, 10));
  if (startParts.length !== 3) {
    return null;
  }
  const dayOfMonth = startParts[2];

  let candidate = from;
  for (let i = 0; i < 24; i += 1) {
    const parts = getZonedDateParts(candidate, trigger.timezone);
    const base = zonedDateTimeToUtc(
      parts.year,
      parts.month,
      dayOfMonth,
      at.hour,
      at.minute,
      trigger.timezone
    );

    if (base > from && (!earliest || base >= earliest)) {
      return base;
    }

    const nextMonth = new Date(candidate.getTime());
    nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1);
    candidate = nextMonth;
  }

  return null;
}

function computeNextRunForCron(trigger: TimeBasedTrigger, from: Date): Date | null {
  if (!trigger.cronExpression) {
    return null;
  }

  const earliest = computeEarliestTriggerTime(trigger);
  let candidate = new Date(Math.max(from.getTime(), earliest?.getTime() ?? from.getTime()));
  candidate = new Date(candidate.getTime() - (candidate.getTime() % MS_PER_MINUTE) + MS_PER_MINUTE);

  for (let i = 0; i < 60 * 24 * 400; i += 1) {
    const parts = getZonedDateParts(candidate, trigger.timezone);
    if (matchesCronExpression(trigger.cronExpression, parts)) {
      if (!earliest || candidate >= earliest) {
        return candidate;
      }
    }
    candidate = new Date(candidate.getTime() + MS_PER_MINUTE);
  }

  return null;
}

function computeNextRunAt(trigger: TimeBasedTrigger, from: Date): Date | null {
  switch (trigger.frequency) {
    case 'once': {
      const earliest = computeEarliestTriggerTime(trigger);
      if (!earliest) {
        return null;
      }
      return earliest > from ? earliest : null;
    }
    case 'daily':
      return computeNextRunForDaily(trigger, from);
    case 'weekly':
      return computeNextRunForWeekly(trigger, from);
    case 'monthly':
      return computeNextRunForMonthly(trigger, from);
    case 'custom':
      return computeNextRunForCron(trigger, from);
    default:
      return null;
  }
}

function findStartNodeIds(nodes: TaskActionNode[], edges: TaskSequenceEdge[]): string[] {
  const allNodeIds = nodes.map(node => node.id);
  const nodesWithIncoming = new Set(edges.map(edge => edge.to));
  const startNodes = allNodeIds.filter(nodeId => !nodesWithIncoming.has(nodeId));
  return startNodes.length > 0 ? startNodes : nodes[0] ? [nodes[0].id] : [];
}

function findEdgesFrom(edges: TaskSequenceEdge[], nodeId: string): TaskSequenceEdge[] {
  return edges.filter(edge => edge.from === nodeId);
}

function cloneContext(context: WorkflowContext): Record<string, unknown> {
  return JSON.parse(JSON.stringify(context));
}

@singleton()
@singleton()
export class TaskSchedulerService {
  private readonly intervalMs: number;
  private timer: NodeJS.Timeout | null = null;
  private disposed = false;
  private readonly runningTasks = new Set<string>();
  private readonly cancelRequested = new Set<string>();

  constructor(
    @inject(TaskService) private readonly taskService: TaskService,
    @inject(ToolsProviderService) private readonly toolsProviderService: ToolsProviderService
  ) {
    const intervalOverride = Number.parseInt(process.env.AGLIT_TASK_POLL_INTERVAL_MS ?? '', 10);
    this.intervalMs =
      Number.isFinite(intervalOverride) && intervalOverride > 5_000 ? intervalOverride : 60_000;
  }

  start(): void {
    if (this.timer || this.disposed) {
      return;
    }
    void this.tick().catch(error => {
      console.error('❌ [TaskScheduler] Initial tick failed:', error);
    });
    this.timer = setInterval(() => {
      void this.tick().catch(error => {
        console.error('❌ [TaskScheduler] Tick failed:', error);
      });
    }, this.intervalMs);
    console.log(
      `⏱️ [TaskScheduler] Started with poll interval ${Math.round(this.intervalMs / 1000)}s`
    );
  }

  stop(): void {
    this.disposed = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    console.log('🛑 [TaskScheduler] Stopped');
  }

  public requestCancel(taskId: string): boolean {
    if (!this.runningTasks.has(taskId)) {
      return false;
    }
    this.cancelRequested.add(taskId);
    return true;
  }

  private ensureNotCancelled(taskId: string): void {
    if (this.cancelRequested.has(taskId)) {
      throw new TaskCancelledError(taskId);
    }
  }

  public async triggerWebhookEvent(event: WebhookEvent): Promise<{ matchedTaskIds: string[] }> {
    let tasks: Task[] = [];
    try {
      tasks = await this.taskService.listTasks();
    } catch (error) {
      console.error('❌ [TaskScheduler] Failed to list tasks for webhook:', error);
      return { matchedTaskIds: [] };
    }

    const matchingTasks = tasks.filter(
      task =>
        task.status === 'active' &&
        matchesWebhookTrigger(task.trigger, event)
    );

    const matchedTaskIds: string[] = [];

    for (const task of matchingTasks) {
      if (this.runningTasks.has(task.id)) {
        continue;
      }
      this.runningTasks.add(task.id);
      matchedTaskIds.push(task.id);
      void this.executeTask(task, { triggerSource: 'webhook', triggerEvent: event }).finally(() => {
        this.runningTasks.delete(task.id);
      });
    }

    return { matchedTaskIds };
  }

  private async tick(): Promise<void> {
    if (this.disposed) {
      return;
    }

    let tasks: Task[] = [];
    try {
      tasks = await this.taskService.listTasks();
    } catch (error) {
      console.error('❌ [TaskScheduler] Failed to list tasks:', error);
      return;
    }

    const now = new Date();

    for (const task of tasks) {
      if (task.status !== 'active') {
        continue;
      }

      if (!task.trigger || task.trigger.length === 0) {
        continue;
      }

      const nextRun = await this.ensureNextRun(task, now);
      if (!nextRun) {
        continue;
      }

      if (nextRun > now) {
        continue;
      }

      if (this.runningTasks.has(task.id)) {
        continue;
      }

      this.runningTasks.add(task.id);
      void this.executeTask(task, { triggerSource: 'time' }).finally(() => {
        this.runningTasks.delete(task.id);
      });
    }
  }

  private async ensureNextRun(task: Task, now: Date): Promise<Date | null> {
    const timeTrigger = getTimeTrigger(task.trigger);
    if (!timeTrigger) {
      if (task.nextRunAt) {
        await this.taskService.updateTask(task.id, { nextRunAt: null });
      }
      return null;
    }

    if (timeTrigger.frequency === 'once' && task.lastRunAt) {
      if (task.nextRunAt) {
        await this.taskService.updateTask(task.id, { nextRunAt: null });
      }
      return null;
    }

    const existing = task.nextRunAt ? new Date(task.nextRunAt) : null;
    if (existing && existing >= now) {
      return existing;
    }

    const next = computeNextRunAt(timeTrigger, now);
    await this.taskService.updateTask(task.id, { nextRunAt: next ? next.toISOString() : null });
    return next;
  }

  private async executeTask(
    task: Task,
    options?: { triggerSource?: WorkflowContext['triggerSource']; triggerEvent?: WebhookEvent }
  ): Promise<void> {
    const startedAt = new Date();
    const runId = randomUUID();
    const triggerSource = options?.triggerSource ?? 'time';
    const workflowContext: WorkflowContext = {
      taskId: task.id,
      taskName: task.name,
      runId,
      triggeredAt: startedAt.toISOString(),
      trigger: task.trigger,
      triggerSource,
      event: options?.triggerEvent,
      results: {},
      nodes: {},
      logs: [],
    };

    if (options?.triggerEvent) {
      workflowContext.results.webhook = {
        eventType: options.triggerEvent.eventType,
        payload: options.triggerEvent.payload,
        headers: options.triggerEvent.headers,
        receivedAt: options.triggerEvent.receivedAt,
      };
    }

    const edges = task.sequence.edges ?? [];
    const nodes = task.sequence.nodes ?? [];
    const nodeMap = new Map(nodes.map(node => [node.id, node]));
    const edgesByFrom = new Map<string, TaskSequenceEdge[]>(
      nodes.map(node => [node.id, findEdgesFrom(edges, node.id)])
    );

    const entryNodes = findStartNodeIds(nodes, edges);
    let runStatus: TaskRunDetail['status'] = 'succeeded';
    let failureReason: string | null = null;

    try {
      for (const entry of entryNodes) {
        const result = await this.executeFromNode(
          task,
          entry,
          workflowContext,
          nodeMap,
          edgesByFrom,
          new Set()
        );

        if (result.status === 'failed') {
          runStatus = 'failed';
          failureReason = result.error?.message ?? `Node ${result.nodeId ?? entry} failed`;
          break;
        }
      }
    } catch (error) {
      if (error instanceof TaskCancelledError) {
        runStatus = 'cancelled';
        failureReason = 'Cancelled by user';
        this.appendLog(workflowContext, 'warn', failureReason);
      } else {
        runStatus = 'failed';
        failureReason = error instanceof Error ? error.message : 'Task execution failed';
      }
    }

    const finishedAt = new Date();
    const executedCount = Object.keys(workflowContext.nodes).length;
    const summary =
      runStatus === 'succeeded'
        ? `Executed ${executedCount} workflow node${executedCount === 1 ? '' : 's'} successfully.`
        : runStatus === 'cancelled'
          ? `Workflow cancelled after ${executedCount} node${executedCount === 1 ? '' : 's'}.`
          : `Workflow stopped after ${executedCount} node${executedCount === 1 ? '' : 's'} due to error: ${failureReason}`;

    const triggerSnapshot = {
      triggerSource,
      triggers: task.trigger,
      scheduledNextRun: task.nextRunAt ?? null,
      event: options?.triggerEvent ?? null,
    };

    const actionSnapshot = {
      workflowContext,
    };

    try {
      await this.taskService.recordTaskRun(task.id, {
        id: runId,
        status: runStatus,
        startedAt: startedAt.toISOString(),
        finishedAt: finishedAt.toISOString(),
        summary,
        errorDetails: failureReason ?? undefined,
        triggerSnapshot,
        actionSnapshot,
        logs: workflowContext.logs,
      });
    } catch (error) {
      console.error('❌ [TaskScheduler] Failed to record task run:', error);
    }

    const nextRef = runStatus === 'succeeded' ? finishedAt : new Date();
    const timeTrigger = getTimeTrigger(task.trigger);
    const next = timeTrigger ? computeNextRunAt(timeTrigger, nextRef) : null;
    try {
      await this.taskService.updateTask(task.id, { nextRunAt: next ? next.toISOString() : null });
    } catch (error) {
      console.error('⚠️ [TaskScheduler] Failed to update nextRunAt:', error);
    }

    this.cancelRequested.delete(task.id);
  }

  private async executeNode(
    task: Task,
    node: TaskActionNode,
    context: WorkflowContext
  ): Promise<NodeExecutionResult> {
    this.ensureNotCancelled(task.id);
    const startedAt = new Date().toISOString();
    context.nodes[node.id] = {
      id: node.id,
      type: node.type,
      startedAt,
      status: 'pending',
    };

    const envVar =
      (node.type === 'call-tool' && node.config.contextEnvironmentVariable) ||
      (node.type === 'condition' && node.config.contextEnvironmentVariable) ||
      DEFAULT_WORKFLOW_CONTEXT_ENV;
    const previousValue = process.env[envVar];
    process.env[envVar] = JSON.stringify(cloneContext(context));

    try {
      switch (node.type) {
        case 'call-tool':
          return await this.executeToolNode(task, node, context);
        case 'condition':
          return this.executeConditionNode(task, node, context);
        case 'ask-llm':
          return await this.executeAskLLMNode(task, node, context);
        case 'map':
          return this.executeMapNode(node, context);
        default:
          throw new Error(`Unsupported node type: ${(node as TaskActionNodeBase).type}`);
      }
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.appendLog(context, 'error', `Node ${node.id} failed: ${err.message}`);
      context.nodes[node.id] = {
        ...context.nodes[node.id],
        finishedAt: new Date().toISOString(),
        status: 'failed',
        error: err.message,
      };
      return { status: 'failed', error: err };
    } finally {
      if (previousValue === undefined) {
        delete process.env[envVar];
      } else {
        process.env[envVar] = previousValue;
      }
    }
  }

  private async executeToolNode(
    _task: Task,
    node: Extract<TaskActionNode, { type: 'call-tool' }>,
    context: WorkflowContext
  ): Promise<NodeExecutionResult> {
    const startedAt = new Date();
    this.appendLog(context, 'info', `Executing tool ${node.config.toolId}`);

    const resolvedArgs = resolveToolArguments(node.config.arguments ?? {}, context);
    const result = await this.toolsProviderService.executeTool(
      node.config.toolId,
      resolvedArgs as Record<string, any>
    );

    const finishedAt = new Date().toISOString();
    context.nodes[node.id] = {
      ...context.nodes[node.id],
      finishedAt,
      status: result.is_error ? 'failed' : 'succeeded',
      result,
      metadata: {
        stopOnError: node.config.stopOnError ?? false,
      },
    };

    const resultKey = node.config.resultKey || node.id;
    context.results[resultKey] = result;

    if (result.is_error && node.config.stopOnError) {
      this.appendLog(
        context,
        'error',
        `Tool ${node.config.toolId} reported error and stopOnError=true: ${JSON.stringify(
          result.content
        )}`
      );
      return { status: 'failed', error: new Error('Tool execution reported error') };
    }

    this.appendLog(
      context,
      result.is_error ? 'warn' : 'info',
      `Tool ${node.config.toolId} finished in ${Math.round(
        (Date.parse(finishedAt) - startedAt.getTime()) / 1000
      )}s`
    );

    return {
      status: result.is_error ? 'failed' : 'succeeded',
      result,
    };
  }

  private executeConditionNode(
    _task: Task,
    node: Extract<TaskActionNode, { type: 'condition' }>,
    context: WorkflowContext
  ): NodeExecutionResult {
    if (
      node.config.script.language !== 'javascript' &&
      node.config.script.language !== 'typescript'
    ) {
      throw new Error(`Unsupported condition script language: ${node.config.script.language}`);
    }

    const source = node.config.script.source;
    if (typeof source !== 'string' || !source.trim()) {
      throw new Error('Condition script source must be a non-empty string');
    }

    let outcome = false;
    try {
      const wrapped = `
        const runCondition = async () => {
          ${source}
        };
        runCondition();
      `;
      const fn = new Function(wrapped) as () => Promise<unknown>;
      const result = fn();
      if (result instanceof Promise) {
        throw new Error('Condition scripts must return synchronously');
      }
      outcome = Boolean(result);
    } catch (error) {
      throw error instanceof Error ? error : new Error(String(error));
    }

    const finishedAt = new Date().toISOString();
    context.nodes[node.id] = {
      ...context.nodes[node.id],
      finishedAt,
      status: 'succeeded',
      result: outcome,
    };
    context.results[node.id] = outcome;

    this.appendLog(
      context,
      'info',
      `Condition ${node.id} evaluated to ${outcome ? 'true' : 'false'}`
    );

    return {
      status: 'succeeded',
      outcome: outcome ? 'true' : 'false',
      result: outcome,
    };
  }

  private async executeAskLLMNode(
    task: Task,
    node: Extract<TaskActionNode, { type: 'ask-llm' }>,
    context: WorkflowContext
  ): Promise<NodeExecutionResult> {
    const promptTemplate = node.config.promptTemplate ?? '';
    const prompt = [
      promptTemplate,
      '',
      '---',
      'Workflow context JSON:',
      JSON.stringify(
        {
          task: {
            id: task.id,
            name: task.name,
          },
          results: context.results,
        },
        null,
        2
      ),
    ].join('\n');

    this.appendLog(
      context,
      'info',
      `Requesting agent ${node.config.agentId} to draft response for node ${node.id}`
    );

    const result = await this.toolsProviderService.executeTool('p1_system_test_agent', {
      agentId: node.config.agentId,
      prompts: [prompt],
      maxPrompts: 1,
      waitSeconds: 15,
    });

    const finishedAt = new Date().toISOString();
    context.nodes[node.id] = {
      ...context.nodes[node.id],
      finishedAt,
      status: result.is_error ? 'failed' : 'succeeded',
      result,
    };

    context.results[node.id] = result;

    if (result.is_error) {
      this.appendLog(
        context,
        'warn',
        `Agent ${node.config.agentId} reported error: ${JSON.stringify(result.content)}`
      );
      return { status: 'failed', error: new Error('Agent execution failed') };
    }

    this.appendLog(
      context,
      'info',
      `Agent ${node.config.agentId} completed ask-llm node ${node.id}`
    );

    return {
      status: 'succeeded',
      result,
    };
  }

  private executeMapNode(
    node: Extract<TaskActionNode, { type: 'map' }>,
    context: WorkflowContext
  ): NodeExecutionResult {
    const source = context.results[node.config.sourceKey];
    const resolved = getValueAtPath(source, node.config.sourcePath);
    const items = Array.isArray(resolved)
      ? resolved
      : Array.isArray((resolved as any)?.items)
        ? (resolved as any).items
        : [];

    const finishedAt = new Date().toISOString();
    context.nodes[node.id] = {
      ...context.nodes[node.id],
      finishedAt,
      status: 'succeeded',
      result: {
        itemsPreview: items.length > 5 ? items.slice(0, 5) : items,
        totalItems: items.length,
        sourceKey: node.config.sourceKey,
        sourcePath: node.config.sourcePath ?? null,
      },
    };

    context.results[node.id] = items;

    this.appendLog(
      context,
      'info',
      `Map node ${node.id} prepared ${items.length} item${items.length === 1 ? '' : 's'} for iteration.`,
      {
        sourceKey: node.config.sourceKey,
        sourcePath: node.config.sourcePath ?? null,
        totalItems: items.length,
      }
    );

    return {
      status: 'succeeded',
      result: items,
    };
  }

  private async executeFromNode(
    task: Task,
    nodeId: string,
    context: WorkflowContext,
    nodeMap: Map<string, TaskActionNode>,
    edgesByFrom: Map<string, TaskSequenceEdge[]>,
    activeStack: Set<string>
  ): Promise<{ status: 'succeeded' | 'failed'; nodeId?: string; error?: Error }> {
    this.ensureNotCancelled(task.id);
    const node = nodeMap.get(nodeId);
    if (!node) {
      return { status: 'succeeded' };
    }

    if (activeStack.has(nodeId)) {
      const error = new Error(`Detected workflow cycle involving node ${nodeId}`);
      this.appendLog(context, 'error', error.message);
      return { status: 'failed', nodeId, error };
    }

    const nextStack = new Set(activeStack);
    nextStack.add(nodeId);

    const result = await this.executeNode(task, node, context);
    if (result.status === 'failed') {
      return { status: 'failed', nodeId, error: result.error };
    }

    const outgoing = edgesByFrom.get(nodeId) ?? [];

    if (node.type === 'condition') {
      const desiredOutcome = result.outcome ?? 'default';
      const target =
        outgoing.find(edge => edge.conditionOutcome === desiredOutcome) ??
        outgoing.find(edge => !edge.conditionOutcome || edge.conditionOutcome === 'default');
      if (!target) {
        return { status: 'succeeded' };
      }
      return await this.executeFromNode(task, target.to, context, nodeMap, edgesByFrom, nextStack);
    }

    if (node.type === 'map') {
      const iterable = Array.isArray(result.result)
        ? result.result
        : Array.isArray((result.result as any)?.items)
          ? (result.result as any).items
          : [];
      const itemKey = node.config.itemContextKey || `${node.id}__currentItem`;
      const previousValue = context.results[itemKey];
      const totalItems = iterable.length;
      const maxItems =
        node.config.maxItems && node.config.maxItems > 0
          ? Math.min(node.config.maxItems, totalItems)
          : totalItems;

      if (totalItems === 0) {
        this.appendLog(context, 'info', `Map node ${node.id} had no iterable items.`);
        return { status: 'succeeded' };
      }

      for (let index = 0; index < maxItems; index += 1) {
        this.ensureNotCancelled(task.id);
        const item = iterable[index];
        context.results[itemKey] = item;
        context.nodes[node.id] = {
          ...context.nodes[node.id],
          metadata: {
            ...(context.nodes[node.id]?.metadata || {}),
            currentIndex: index,
            totalItems,
            itemContextKey: itemKey,
          },
        };

        for (const edge of outgoing) {
          if (edge.conditionOutcome && edge.conditionOutcome !== 'default') {
            continue;
          }
          const traverse = await this.executeFromNode(
            task,
            edge.to,
            context,
            nodeMap,
            edgesByFrom,
            nextStack
          );
          if (traverse.status === 'failed') {
            if (previousValue === undefined) {
              delete context.results[itemKey];
            } else {
              context.results[itemKey] = previousValue;
            }
            return traverse;
          }
        }
      }

      if (previousValue === undefined) {
        delete context.results[itemKey];
      } else {
        context.results[itemKey] = previousValue;
      }

      return { status: 'succeeded' };
    }

    for (const edge of outgoing) {
      if (edge.conditionOutcome && edge.conditionOutcome !== 'default') {
        continue;
      }
      const traverse = await this.executeFromNode(
        task,
        edge.to,
        context,
        nodeMap,
        edgesByFrom,
        nextStack
      );
      if (traverse.status === 'failed') {
        return traverse;
      }
    }

    return { status: 'succeeded' };
  }

  private appendLog(
    context: WorkflowContext,
    level: TaskRunLogEntry['level'],
    message: string,
    metadata?: Record<string, unknown>
  ): void {
    const entry: TaskRunLogEntry = {
      timestamp: new Date().toISOString(),
      level,
      message,
      ...(metadata ? { metadata } : {}),
    };
    context.logs.push(entry);
  }
}
