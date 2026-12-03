import { buildEmployeeChatPath } from '@aglit-ai/types';
import type { TaskDef, TaskRunDef } from '@aglit-ai/types/generated/tool-schemas';
import { getToolActionInputSchema } from '@aglit-ai/types/generated/tool-schemas';
import type { NativeSessionStore } from './sessionStore';
import { validateNativeInput } from './schemaValidation';
import { nextNativeTaskRun, validateNativeTaskTriggers } from './taskSchedule';

export const NATIVE_TASK_ACTIONS = ['create', 'update', 'delete', 'list', 'get', 'run', 'cancel', 'list_runs', 'get_run', 'get_active_count', 'open_project_chat'] as const;
export type NativeTask = TaskDef & { kind: 'task' | 'project'; ticketId: string; chatSessionId?: string; latestRunId?: string; latestRunStatus?: string; latestRunSummary?: string; latestRunChatSessionId?: string; latestRunStartedAt?: string; latestRunFinishedAt?: string; projectColor?: string; workDays?: string[] };
export type NativeTaskRun = TaskRunDef & { sessionId: string; employeeId: string; logs: unknown[] };
export type NativeTaskSnapshot = { version: 1; counter: number; tasks: NativeTask[]; runs: NativeTaskRun[] };
export type NativeTaskPersistence = { load(): Promise<unknown>; save(value: NativeTaskSnapshot): Promise<void> };
export type NativeTaskNotice = { task: NativeTask; run?: NativeTaskRun; kind: 'due' | 'succeeded' | 'failed'; body: string };
type Options = {
  sessions: NativeSessionStore; persistence: NativeTaskPersistence; uuid(): string;
  reserveTicket?(taskId:string):Promise<string|null>; agentName?():string;
  beforeMutation?(): Promise<void>; now?(): number; canStart(): boolean; notify(notice: NativeTaskNotice): Promise<void>;
  reschedule(tasks: NativeTask[]): Promise<void>; report?(message: string): void; onUnavailableSavedTasks?(): void;
};
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));
function workDay(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}
const fields = new Set(['name', 'kind', 'description', 'categories', 'status', 'priority', 'resolution', 'resolutionNote', 'trigger', 'sequence', 'parentTaskId', 'blockedByTaskIds', 'nextRunAt', 'icon', 'complexity', 'project_color', 'completion_artifacts']);
const ignoredPresentation = new Set(['requestedByEmail', 'allowedNotificationRecipientEmails', 'source']);
function bindRunChat(run: NativeTaskRun, task: NativeTask) {
  const sequence = run.actionSnapshot ?? task.sequence, node = sequence.tool;
  if (!node || typeof node !== 'object' || !('id' in node) || typeof node.id !== 'string') throw new Error('Saved local run action snapshot is invalid');
  run.actionSnapshot = { ...copy(sequence), workflowContext: {
    sessionId: run.sessionId,
    nodes: { [node.id]: { metadata: { chatSessionId: run.sessionId, chatEmployeeId: run.employeeId } } },
  } };
}


export function nativeTaskActionSchema(action: string) {
  if (!(NATIVE_TASK_ACTIONS as readonly string[]).includes(action)) throw new Error(`Task action ${action} is unavailable on this phone`);
  const schema = getToolActionInputSchema('p1_task', action);
  if (!schema) throw new Error('Generated task contract is unavailable');
  return schema;
}

/** One account/computer-owned native store. IDs select existing records, never authority. */
export class NativeTaskStore {
  private snapshot: NativeTaskSnapshot = { version: 1, counter: 0, tasks: [], runs: [] };
  private readonly unavailableTasks: NativeTask[] = [];
  private readonly unavailableRuns: NativeTaskRun[] = [];
  private writes: Promise<unknown> = Promise.resolve();
  private requests: Promise<unknown> = Promise.resolve();
  private listeners = new Set<() => void>();
  private deferredTodoReviews = new Map<string, { taskId: string; addedTodo: boolean }>();
  private currentRun: string | null = null;
  private pumping = false;
  private pendingRequests = 0;
  private closed = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private releaseSessions: (() => void) | undefined;
  private readonly now: () => number;
  private constructor(private options: Options) { this.now = options.now ?? Date.now; }

  static async open(options: Options) {
    const store = new NativeTaskStore(options), saved = await options.persistence.load();
    if (saved !== null && saved !== undefined) {
      const value = saved as NativeTaskSnapshot, original = JSON.stringify(value);
      if (value.version !== 1 || !Number.isSafeInteger(value.counter) || value.counter < 0 || !Array.isArray(value.tasks) || value.tasks.length > 200 || !Array.isArray(value.runs) || value.runs.length > 500 || original.length > 4_000_000) throw new Error('Saved local tasks are invalid');
      const employeeId = options.sessions.employeeId;
      const ids = new Set<string>();
      const tasks = new Map<string, NativeTask>();
      for (const task of value.tasks) {
        if (!task.id || ids.has(task.id)) throw new Error('Saved task identity is invalid');
        ids.add(task.id);
        if (task.sequence?.tool?.config?.employeeId !== employeeId) {
          store.unavailableTasks.push(task);
          continue;
        }
        if (!task.ticketId || !task.name || !['draft', 'active', 'paused', 'ready_for_review', 'completed'].includes(task.status)) throw new Error('Saved task identity is invalid');
        validateNativeTaskTriggers(task.trigger);
        tasks.set(task.id, task);
      }
      const runIds = new Set<string>();
      const runs: NativeTaskRun[] = [];
      for (const run of value.runs) {
        if (!run.id || runIds.has(run.id) || !ids.has(run.taskId)) throw new Error('Saved task run identity is invalid');
        runIds.add(run.id);
        const task = tasks.get(run.taskId);
        if (!task || run.employeeId !== employeeId) {
          store.unavailableRuns.push(run);
          continue;
        }
        if (!['pending', 'running', 'succeeded', 'failed', 'cancelled'].includes(run.status)) throw new Error('Saved task run identity is invalid');
        options.sessions.conversation(run.sessionId);
        runs.push(run);
      }
      const owned = { ...value, tasks: [...tasks.values()], runs };
      const beforeRepair = JSON.stringify(owned);
      for (const run of runs) {
        const task = tasks.get(run.taskId)!;
        bindRunChat(run, task);
        // A process restart cannot prove that an old provider completed.
        if (run.status === 'running') {
          run.status = 'failed';
          run.finishedAt = new Date(store.now()).toISOString();
          run.summary = 'Interrupted when the mobile runtime stopped. Run the task again to continue.';
          if (task.latestRunId === run.id) {
            task.latestRunStatus = run.status;
            task.latestRunSummary = run.summary;
            task.latestRunFinishedAt = run.finishedAt;
          }
        }
      }
      store.snapshot = copy(owned);
      if (JSON.stringify(owned) !== beforeRepair) await store.persist();
      if (store.unavailableTasks.length || store.unavailableRuns.length) options.onUnavailableSavedTasks?.();
    }
    store.releaseSessions = options.sessions.subscribe(event => { if (event.type === 'active_chats_changed') { store.changed(); store.wake(); } });
    store.wake();
    return store;
  }
  subscribe(listener: () => void) { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  reviewChats() {
    const activeSessionIds = new Set(this.options.sessions.activeSummaries().map(session => session.sessionId));
    const runningTaskIds = new Set(this.snapshot.runs.filter(run => run.status === 'running').map(run => run.taskId));
    return this.snapshot.tasks.flatMap(task => {
      const sessionId = task.latestRunChatSessionId ?? task.chatSessionId;
      return sessionId && task.status === 'ready_for_review' && !activeSessionIds.has(sessionId) && !runningTaskIds.has(task.id)
        ? [{ sessionId, employeeId: this.options.sessions.employeeId, ticketId: task.ticketId, taskName: task.name, taskId: task.id }] : [];
    });
  }
  async reconcileTodoReview(sessionId: string, addedTodo: boolean) {
    const owners = this.snapshot.tasks.filter(task => task.kind === 'task' &&
      (task.latestRunChatSessionId ?? task.chatSessionId) === sessionId);
    if (owners.length !== 1 || (owners[0].status === 'completed' && !addedTodo)) return;
    const { items } = await this.options.sessions.todo(sessionId, { action: 'view' });
    if (!Array.isArray(items)) return;
    const todos = items.filter(item => !item.type || item.type === 'todo');
    const ready = todos.length > 0 && todos.every(item => item.status === 'completed' || item.status === 'cancelled');
    const current = owners[0].status;
    if (ready ? current === 'ready_for_review' || current === 'completed' : current !== 'ready_for_review' && current !== 'completed') return;
    const deferIfActive = (taskId: string) => {
      if (!ready || !this.hasReviewActivity(taskId, sessionId)) return false;
      this.deferredTodoReviews.set(sessionId, { taskId, addedTodo });
      return true;
    };
    if (deferIfActive(owners[0].id)) return;
    await this.mutate(() => {
      const task = this.task(owners[0].id);
      if (task.status !== current || (task.latestRunChatSessionId ?? task.chatSessionId) !== sessionId) return;
      if (deferIfActive(task.id)) return;
      delete task.resolution;
      delete task.resolutionNote;
      task.status = ready ? 'ready_for_review' : 'active';
      task.updatedAt = new Date(this.now()).toISOString();
    });
  }
  openTaskChats() {
    return this.snapshot.tasks.flatMap(task => {
      const sessionId = task.latestRunChatSessionId ?? task.chatSessionId;
      return sessionId && task.status !== 'completed' && task.status !== 'ready_for_review' && task.latestRunStatus !== 'cancelled'
        ? [{ sessionId, ticketId: task.ticketId }] : [];
    });
  }
  private assertOpen() { if (this.closed) throw new Error('Local task runtime closed'); }
  private hasReviewActivity(taskId: string, sessionId: string) {
    return this.options.sessions.isActive(sessionId) ||
      this.snapshot.runs.some(run => run.taskId === taskId && run.status === 'running');
  }
  private changed() {
    for (const listener of this.listeners) listener();
    for (const [sessionId, { taskId, addedTodo }] of this.deferredTodoReviews) {
      if (this.hasReviewActivity(taskId, sessionId)) continue;
      this.deferredTodoReviews.delete(sessionId);
      void this.reconcileTodoReview(sessionId, addedTodo).catch(error => this.options.report?.(String(error)));
    }
  }
  private async persist() {
    // Keep records for other owners in storage without exposing them to task
    // lookups, chat bindings, or the scheduler for the current employee.
    const saved = {
      ...this.snapshot,
      tasks: [...this.snapshot.tasks, ...this.unavailableTasks],
      runs: [...this.snapshot.runs, ...this.unavailableRuns],
    };
    if (saved.tasks.length > 200 || saved.runs.length > 500 || JSON.stringify(saved).length > 4_000_000) throw new Error('Local task storage is full');
    await this.options.persistence.save(copy(saved));
  }
  private async mutate<T>(change: () => T) {
    const pending = this.writes.then(async () => {
      this.assertOpen(); const previous = copy(this.snapshot);
      try {
        const result = change();
        await this.persist(); this.changed(); return result;
      } catch (error) { this.snapshot = previous; throw error; }
    });
    this.writes = pending.catch(() => {}); return pending;
  }
  private task(id: unknown) {
    const task = this.snapshot.tasks.find(task => task.id === id || task.ticketId === id);
    if (!task) throw new Error('Unknown local task'); return task;
  }
  private project(task: NativeTask): NativeTask {
    const result = copy(task);
    result.workDays = [...new Set(this.snapshot.runs.flatMap(run => run.taskId === task.id && run.startedAt
      ? [workDay(run.startedAt), workDay(run.finishedAt)].filter((date): date is string => date !== null) : []))];
    // This is a live projection, never a persisted substitute for the original RPC.
    const sessionId = task.latestRunChatSessionId ?? task.chatSessionId;
    const session = task.status !== 'completed' && sessionId
      ? this.options.sessions.activeSummaries().find(item => item.sessionId === sessionId)
      : undefined;
    const needsInput = session?.awaitingUserMessage === true;
    const needsApproval = session?.hasPendingApproval === true;
    if (needsInput) result.attentionReason = 'Needs input';
    else if (needsApproval) result.attentionReason = 'Approval needed';
    if (session && task.latestRunId && task.latestRunStatus === 'running') {
      result.latestRunExecution = {
        runId: task.latestRunId,
        state: needsInput || needsApproval ? 'paused' : 'running',
        isActive: !needsInput && !needsApproval,
        ...(needsInput ? { reason: 'reply' } : needsApproval ? { reason: 'approval' } : {}),
      };
    }
    return result;
  }
  private run(taskId: string, id: unknown) {
    const run = this.snapshot.runs.find(run => run.taskId === taskId && run.id === id);
    if (!run) throw new Error('Unknown local task run'); return run;
  }
  private validateDefinition(input: Record<string, unknown>, previous?: NativeTask) {
    if (Array.isArray(input.allowedNotificationRecipientEmails) && input.allowedNotificationRecipientEmails.length) throw new Error('Remote notification recipients are unavailable on this phone');
    for (const key of Object.keys(input)) if (!fields.has(key) && !ignoredPresentation.has(key) && !['action', 'taskId'].includes(key)) throw new Error(`Task field ${key} is unavailable on this phone`);
    if ('name' in input && (typeof input.name !== 'string' || !input.name.trim() || input.name.length > 200)) throw new Error('Enter a task name of at most 200 characters');
    if (input.parentTaskId !== undefined && input.parentTaskId !== null) { if (input.parentTaskId === previous?.id) throw new Error('A task cannot be its own parent'); this.task(input.parentTaskId); }
    if (input.blockedByTaskIds !== undefined) for (const id of input.blockedByTaskIds as string[]) { if (id === previous?.id) throw new Error('A task cannot depend on itself'); this.task(id); }
    const trigger = (input.trigger ?? previous?.trigger ?? []) as NativeTask['trigger']; validateNativeTaskTriggers(trigger);
    const sequence = (input.sequence ?? previous?.sequence) as NativeTask['sequence'] | undefined;
    if (sequence) {
      const config = sequence.tool?.config, args = config?.arguments;
      if (Object.keys(sequence).some(key => key !== 'tool') || Object.keys(config ?? {}).some(key => !['toolId', 'employeeId', 'arguments'].includes(key))) throw new Error('Task workflow policies and sequence overrides are unavailable on this phone');
      if (config?.employeeId !== this.options.sessions.employeeId || config.toolId !== 'p1_chat' || args?.action !== 'send_message' || typeof args.message !== 'string' || !args.message.trim() || args.message.length > 16000) throw new Error('Mobile tasks must send a message to this computer’s agent');
      if (Object.keys(args).some(key => !['action', 'message', 'create_session_id'].includes(key))) throw new Error('Task attachments and execution overrides are unavailable on this phone');
    }
    if (input.nextRunAt !== undefined && input.nextRunAt !== null && (typeof input.nextRunAt !== 'string' || !Number.isFinite(Date.parse(input.nextRunAt)))) throw new Error('Invalid next run time');
  }
  private next(task: NativeTask, after = this.now()) { return task.status === 'active' ? nextNativeTaskRun(task.trigger, after) : null; }
  private async reschedule() { try { await this.options.reschedule(copy(this.snapshot.tasks)); } catch (error) { this.options.report?.(String(error)); } }

  hasActiveWork() { return this.pendingRequests > 0 || this.pumping || this.currentRun !== null || this.snapshot.runs.some(run => run.status === 'running'); }

  execute(value: unknown, sessionId?: string): Promise<Record<string, unknown>> {
    this.pendingRequests++;
    const pending = this.requests.then(() => this.executeRequest(value, sessionId));
    this.requests = pending.catch(() => {});
    return pending.finally(() => { this.pendingRequests--; });
  }
  private async executeRequest(value: unknown, sessionId?: string): Promise<Record<string, unknown>> {
    this.assertOpen();
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('A task request is required');
    const input = value as Record<string, unknown>, action = input.action;
    if (typeof action !== 'string') throw new Error('A task action is required');
    validateNativeInput(nativeTaskActionSchema(action), input);
    await this.writes;
    if (['create', 'update', 'run'].includes(action)) {
      if (action === 'create') this.validateDefinition(input);
      if (action === 'update') this.validateDefinition(input, this.task(input.taskId));
      if (action === 'run' && Object.keys(input).some(key => !['action', 'taskId', 'triggerSource'].includes(key))) throw new Error('Mobile runs use the saved task; overrides are unavailable');
      await this.options.beforeMutation?.(); this.assertOpen();
    }
    const result = (data: Record<string, unknown>) => ({ success: true, action, ...copy(data) });
    if (action === 'get_active_count') {
      const active = this.snapshot.runs.filter(run => run.status === 'running'), busy = this.options.sessions.isBusy();
      return result({ activeCount: active.length, startingCount: 0, runningCount: active.length, activeProviderCount: busy ? 1 : 0, maxConcurrentProviders: 1, availableProviderSlots: busy ? 0 : 1, shouldQueueNewTasks: busy, advisory: busy ? 'This phone is working. New task runs will queue.' : 'This phone can start one task.', tasks: active.map(run => ({ taskId: run.taskId, name: this.task(run.taskId).name, state: 'running', sessionId: run.sessionId })) });
    }
    if (action === 'list') {
      let tasks = this.snapshot.tasks.map(task => this.project(task)).filter(task => (!input.status || task.status === input.status) && (!input.kind || task.kind === input.kind) && (!input.search || `${task.name} ${task.description ?? ''}`.toLowerCase().includes(String(input.search).toLowerCase())));
      const date = (task: NativeTask) => input.date_field === 'created' ? task.createdAt : input.date_field === 'updated' ? task.updatedAt : task.lastRunAt ?? task.createdAt;
      tasks = tasks.filter(task => (!input.range_start || date(task) >= String(input.range_start)) && (!input.range_end || date(task) < String(input.range_end)) && (!input.project_id || (input.project_id === 'unassigned' ? !task.parentTaskId : task.parentTaskId === input.project_id)));
      if (input.needs_attention === true) tasks = tasks.filter(task => Boolean(task.attentionReason));
      const ranks = { active: 0, paused: 1, draft: 2, completed: 3 };
      tasks.sort((a, b) => (input.prioritize_actionable ? ranks[a.status] - ranks[b.status] : 0) || date(b).localeCompare(date(a)) || a.id.localeCompare(b.id));
      const start = input.cursor ? tasks.findIndex(task => task.id === input.cursor) + 1 : 0;
      if (input.cursor && !start) throw new Error('Task cursor is no longer available');
      const limit = Math.min(Number(input.limit ?? 100), 100), page = tasks.slice(start, start + limit), more = start + page.length < tasks.length;
      return result({ tasks: page, total: tasks.length, hasMore: more, ...(more ? { nextCursor: page[page.length - 1].id } : {}) });
    }
    if (action === 'create') {
      this.validateDefinition(input);
      const id = this.options.uuid();
      let globalTicket:string|null = null;
      globalTicket = await this.options.reserveTicket?.(id) ?? null;
      if (globalTicket && !/^[A-Z][A-Z0-9]*-[1-9][0-9]*$/.test(globalTicket)) globalTicket = null;
      const task = await this.mutate(() => {
        if (this.snapshot.tasks.length >= 200) throw new Error('This computer has reached its 200-task limit');
        const stamp = new Date(this.now()).toISOString();
        const localPrefix = (this.options.agentName?.() || 'TASK').replace(/[^a-z0-9]/gi,'').toUpperCase().slice(0,4) || 'TASK';
        const task: NativeTask = { id, ticketId: globalTicket || `${localPrefix}-${++this.snapshot.counter}`, name: String(input.name).trim(), kind: input.kind === 'project' ? 'project' : 'task', status: input.status as NativeTask['status'] ?? 'draft', trigger: [], sequence: { tool: { id: this.options.uuid(), type: 'call-tool', config: { toolId: 'p1_chat', employeeId: this.options.sessions.employeeId, arguments: { action: 'send_message', message: String(input.description ?? input.name) } } } }, createdAt: stamp, updatedAt: stamp };
        for (const field of fields) if (input[field] !== undefined) (task as unknown as Record<string, unknown>)[field === 'completion_artifacts' ? 'completionArtifacts' : field === 'project_color' ? 'projectColor' : field] = copy(input[field]);
        task.nextRunAt = input.nextRunAt as string | undefined ?? this.next(task) ?? undefined;
        this.snapshot.tasks.push(task); return copy(task);
      });
      await this.reschedule(); this.wake(); return result({ taskId: task.id, task });
    }
    const task = this.task(input.taskId ?? input.task_id);
    if (action === 'get') return result({ taskId: task.id, task: this.project(task), chatLink: task.chatSessionId ? buildEmployeeChatPath(this.options.sessions.employeeId, { deviceId: this.options.sessions.deviceId, sessionId: task.chatSessionId }) : null });
    if (action === 'list_runs') {
      const runs = this.snapshot.runs.filter(run => run.taskId === task.id).slice().reverse(), start = input.cursor ? runs.findIndex(run => run.id === input.cursor) + 1 : 0;
      if (input.cursor && !start) throw new Error('Run cursor is no longer available');
      const page = runs.slice(start, start + Math.max(1, Math.min(100, Number(input.limit ?? 10)))), more = start + page.length < runs.length;
      return result({ taskId: task.id, runs: page.map(run => ({ ...run, execution_state: run.status === 'pending' ? 'waiting' : run.status, blocked_state: run.status === 'pending' ? 'blocked' : 'unknown' })), has_more: more, ...(more ? { next_cursor: page[page.length - 1].id } : {}), detail_read_required: true });
    }
    if (action === 'get_run') return result({ taskId: task.id, task: { name: task.name, status: task.status }, run: this.run(task.id, input.runId) });
    if (action === 'open_project_chat') {
      if (task.kind !== 'project') throw new Error('This task is not a Project');
      if (!task.chatSessionId) { this.assertOpen(); const session = await this.options.sessions.create(); this.assertOpen(); await this.options.sessions.bindTask(session.id, task); this.assertOpen(); await this.mutate(() => { this.task(task.id).chatSessionId = session.id; }); }
      return result({ task: this.project(this.task(task.id)) });
    }
    if (action === 'update') {
      this.validateDefinition(input, task);
      const updated = await this.mutate(() => {
        const current = this.task(task.id);
        for (const field of fields) if (input[field] !== undefined) (current as unknown as Record<string, unknown>)[field === 'completion_artifacts' ? 'completionArtifacts' : field === 'project_color' ? 'projectColor' : field] = copy(input[field]);
        current.updatedAt = new Date(this.now()).toISOString();
        if (current.status === 'completed') delete current.attentionReason;
        if (input.trigger !== undefined || input.status !== undefined) current.nextRunAt = this.next(current) ?? undefined;
        return copy(current);
      });
      if (updated.status === 'paused') await this.cancel(task.id);
      // Completion can be reported by the running agent. Let that turn finish;
      // explicit pause/cancel remains the way to interrupt execution.
      if (updated.status === 'completed') await this.cancel(task.id, true);
      await this.reschedule(); this.wake(); return result({ taskId: task.id, task: this.project(this.task(task.id)) });
    }
    if (action === 'delete') {
      if (this.snapshot.runs.some(run => run.taskId === task.id && ['pending', 'running'].includes(run.status))) throw new Error('Cancel the task before deleting it');
      await this.mutate(() => { if (this.snapshot.tasks.some(row => row.parentTaskId === task.id || row.blockedByTaskIds?.includes(task.id))) throw new Error('Remove references from dependent tasks before deleting'); this.snapshot.tasks = this.snapshot.tasks.filter(row => row.id !== task.id); this.snapshot.runs = this.snapshot.runs.filter(row => row.taskId !== task.id); });
      await this.reschedule(); return result({ taskId: task.id, deleted: true });
    }
    if (action === 'cancel') {
      if (input.complete_session_id === undefined) return result({ taskId: task.id, cancelled: await this.cancel(task.id) });
      if (!sessionId || sessionId !== input.complete_session_id || task.kind !== 'task' ||
          (task.latestRunChatSessionId ?? task.chatSessionId) !== sessionId) {
        throw new Error('The owning task chat is required to terminate this task.');
      }
      this.options.sessions.conversation(sessionId);
      const resolution = input.resolution === 'duplicate' || input.resolution === 'wont_do' ? input.resolution : 'cancelled';
      const reason = 'Terminated from Notifications; remaining work was cancelled.';
      const closed = await this.mutate(() => {
        const current = this.task(task.id);
        if (current.status === 'completed') return ['cancelled', 'duplicate', 'wont_do'].includes(current.resolution ?? '');
        current.status = 'completed';
        current.resolution = resolution;
        current.resolutionNote = reason;
        current.updatedAt = new Date(this.now()).toISOString();
        delete current.nextRunAt;
        delete current.attentionReason;
        return true;
      });
      if (!closed) return result({ taskId: task.id, cancelled: false });
      this.options.sessions.stop(sessionId);
      await this.cancel(task.id);
      await this.reschedule();
      const { items } = await this.options.sessions.todo(sessionId, { action: 'view', statusFilter: 'unresolved' });
      for (const item of items ?? []) {
        if (!item.type || item.type === 'todo') await this.options.sessions.todo(sessionId, {
          action: 'mark_done', todoId: item.id, cancelledType: 'no_longer_needed', cancelledReason: reason,
        });
      }
      return result({ taskId: task.id, cancelled: true });
    }
    if (action === 'run') {
      if (Object.keys(input).some(key => !['action', 'taskId', 'triggerSource'].includes(key))) throw new Error('Mobile runs use the saved task; overrides are unavailable');
      return result(await this.enqueue(task.id));
    }
    throw new Error('Unsupported local task action');
  }
  private async enqueue(taskId: string) {
    const task = this.task(taskId);
    if (task.kind === 'project') throw new Error('Open the Project chat instead of running a Project');
    if (task.status === 'paused' || task.status === 'ready_for_review' || task.status === 'completed') throw new Error('Activate the task before running it');
    for (const id of task.blockedByTaskIds ?? []) if (this.task(id).status !== 'completed') throw new Error('This task is waiting for its dependencies');
    const existing = this.snapshot.runs.find(run => run.taskId === task.id && ['pending', 'running'].includes(run.status));
    if (existing) return { taskId: task.id, runId: existing.id, sessionId: existing.sessionId, employeeId: existing.employeeId, status: 'started', completionPending: true, run: copy(existing) };
    this.assertOpen();
    const session = await this.options.sessions.create();
    this.assertOpen();
    await this.options.sessions.bindTask(session.id, task);
    this.assertOpen();
    const run = await this.mutate(() => {
      if (this.snapshot.runs.length >= 500) throw new Error('This computer has reached its 500-run history limit');
      // Serialize the admission check with the run receipt.
      if (this.snapshot.runs.some(row => row.taskId === task.id && ['pending', 'running'].includes(row.status))) throw new Error('The task already has a queued run');
      const run: NativeTaskRun = { id: this.options.uuid(), taskId: task.id, sessionId: session.id, employeeId: this.options.sessions.employeeId, status: 'pending', startedAt: new Date(this.now()).toISOString(), logs: [] };
      bindRunChat(run, this.task(task.id));
      this.snapshot.runs.push(run); const current = this.task(task.id); current.chatSessionId = session.id; current.latestRunChatSessionId = session.id; current.latestRunId = run.id; current.latestRunStatus = run.status; current.updatedAt = run.startedAt;
      return copy(run);
    });
    this.wake(); return { taskId: task.id, runId: run.id, sessionId: session.id, employeeId: run.employeeId, status: 'started', completionPending: true, run };
  }
  private async cancel(taskId: string, pendingOnly = false) {
    const runs = this.snapshot.runs.filter(run => run.taskId === taskId && (pendingOnly ? run.status === 'pending' : ['pending', 'running'].includes(run.status)));
    for (const run of runs) this.options.sessions.stop(run.sessionId);
    if (runs.length) await this.mutate(() => {
      for (const run of runs) { const current = this.run(taskId, run.id); current.status = 'cancelled'; current.finishedAt = new Date(this.now()).toISOString(); current.summary = 'Stopped by the user'; }
      const task = this.task(taskId); task.latestRunStatus = 'cancelled'; task.latestRunFinishedAt = new Date(this.now()).toISOString();
    });
    return runs.length > 0;
  }
  wake() { if (!this.closed) { clearTimeout(this.timer); this.timer = setTimeout(() => { this.timer = undefined; void this.pump().catch(error => this.options.report?.(String(error))); }, 0); } }
  private async pump() {
    if (this.pumping || this.closed) return;
    this.pumping = true;
    try {
      await this.writes;
      if (!this.options.canStart() || this.options.sessions.isBusy()) return;
      for (const id of this.snapshot.tasks.filter(task => task.status === 'active' && task.nextRunAt && Date.parse(task.nextRunAt) <= this.now()).map(task => task.id)) {
        try { const admission = this.requests.then(() => this.enqueue(id)); this.requests = admission.catch(() => {}); await admission; await this.mutate(() => { const current = this.task(id); current.nextRunAt = this.next(current) ?? undefined; }); }
        catch (error) { this.options.report?.(String(error)); }
      }
      const pending = this.snapshot.runs.find(run => run.status === 'pending' && !['paused', 'ready_for_review', 'completed'].includes(this.task(run.taskId).status));
      if (!pending || !this.options.canStart() || this.options.sessions.isBusy()) return;
      const runId = pending.id, taskId = pending.taskId, sessionId = pending.sessionId;
      const message = String(this.task(taskId).sequence.tool.config.arguments!.message);
      this.currentRun = runId;
      const admitted = await this.mutate(() => {
        const run = this.run(taskId, runId), task = this.task(taskId);
        if (run.status !== 'pending' || ['paused', 'ready_for_review', 'completed'].includes(task.status)) return false;
        run.status = 'running'; run.startedAt = new Date(this.now()).toISOString(); task.latestRunStatus = 'running'; task.lastRunAt = run.startedAt; task.latestRunStartedAt = run.startedAt;
        return true;
      });
      if (!admitted) return;
      // Finish any cancellation admitted while the running receipt was saving.
      await this.requests;
      if (this.closed || this.run(taskId, runId).status !== 'running') return;
      if (['paused', 'ready_for_review', 'completed'].includes(this.task(taskId).status)) { await this.cancel(taskId); return; }
      if (!this.options.canStart() || this.options.sessions.isBusy()) {
        await this.mutate(() => {
          const run = this.run(taskId, runId), task = this.task(taskId);
          if (run.status !== 'running') return;
          run.status = ['paused', 'ready_for_review', 'completed'].includes(task.status) ? 'cancelled' : 'pending';
          if (run.status === 'cancelled') { run.finishedAt = new Date(this.now()).toISOString(); run.summary = 'Stopped before execution'; }
          task.latestRunStatus = run.status;
        });
        return;
      }
      let failed: string | undefined;
      try { await this.options.sessions.run(sessionId, message); }
      catch (error) { failed = error instanceof Error ? error.message : 'Task execution failed'; }
      await this.mutate(() => {
        const run = this.run(taskId, runId), task = this.task(taskId);
        if (run.status === 'cancelled') return;
        const conversation = this.options.sessions.conversation(sessionId), response = [...conversation.messages].reverse().find(message => message.role === 'assistant');
        run.status = failed ? 'failed' : 'succeeded'; run.finishedAt = new Date(this.now()).toISOString(); run.summary = failed ?? String(response?.content || 'Task finished');
        task.latestRunStatus = run.status; task.latestRunFinishedAt = run.finishedAt; task.latestRunSummary = run.summary; task.updatedAt = run.finishedAt;
        if (failed) task.attentionReason = failed;
        else if (task.status !== 'completed' && task.status !== 'ready_for_review' && !task.nextRunAt) task.attentionReason = 'Run finished. Review the result or mark this task completed.';
        else delete task.attentionReason;
      });
      const run = copy(this.run(taskId, runId)), task = copy(this.task(taskId));
      if (run.status !== 'cancelled' && !this.closed) await this.options.notify({ task, run, kind: failed ? 'failed' : 'succeeded', body: run.summary ?? task.name });
      await this.reschedule();
    } finally {
      this.currentRun = null; this.pumping = false;
      if (!this.closed) { clearTimeout(this.timer); this.timer = setTimeout(() => { this.timer = undefined; void this.pump().catch(error => this.options.report?.(String(error))); }, this.snapshot.runs.some(run => run.status === 'pending') ? 1000 : 15000); }
    }
  }
  async close() { if (this.closed) { await this.writes; return; } this.closed = true; clearTimeout(this.timer); this.releaseSessions?.(); this.listeners.clear(); if (this.currentRun) { const run = this.snapshot.runs.find(run => run.id === this.currentRun); if (run) this.options.sessions.stop(run.sessionId); } await this.writes; }
}
