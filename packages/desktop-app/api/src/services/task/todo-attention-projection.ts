import * as path from 'node:path';

import { subscribeSessionTodoChanges } from '@aglit-ai/runtime-api/node/conversations/session-todo-store';
import {
  getActiveProviderInvocations,
  setActiveSessionsChangeCallback,
  subscribeToGlobalSessionEvents,
  wasSessionUserCancelled,
} from '../chat/chat-orchestrator-service';
import type { ChatHistoryService } from '../chat/chat-history-service';
import type { SessionTodoService } from '../chat/session-todo-service';
import type { FileStorageManager } from '../core/file-storage-manager';
import type { PausedToolService } from '../../runtime/desktop-approvals';
import { getTaskDefinitionEmployeeId } from './task-definition-contract';
import type { TaskService } from './task-service';

type TodoCandidate = {
  sessionId: string; employeeId: string; taskId?: string; taskName?: string; ticketId?: string;
};
export type TodoAttention = {
  openTodoChats: Array<TodoCandidate & { openTodoCount: number }>;
  reviewChats: TodoCandidate[];
  waitingChats: Array<TodoCandidate & { waitingOn: string; since?: string; deadlineAt?: string }>;
};
type Deps = {
  storage: FileStorageManager;
  tasks: Pick<TaskService, 'listTasks'>;
  todos: Pick<SessionTodoService, 'list' | 'getSummary' | 'getSessionPath'>;
  conversations: Pick<ChatHistoryService, 'getConversationById'>;
  approvals: Pick<PausedToolService, 'ensureStorageLoaded' | 'listPendingApprovalsForSession'>;
};

/** Writes that can change the attention inventory: task definitions and runs. */
const TASK_NAMESPACES = ['tasks', 'managed-task-runtime'] as const;
const APPROVAL_EVENT = /approval|paused|stopped|terminal|ended/i;
const CHANGE_DEBOUNCE_MS = 250;

/**
 * Device-side projection of the Notifications to-do inventory (stuck, review, waiting).
 * It is recomputed only after a commit that can change it (task, todo, session or
 * approval change) and pushed to followers, so no reader rescans on a timer.
 * Per-chat todo summaries and ownership checks are cached and invalidated by the todo
 * file that changed, so a recompute reads only the task list. Rows are unfiltered:
 * every reader applies its own authorized scope before anything leaves the device.
 */
export class TodoAttentionProjection {
  private started?: Promise<void>;
  private generation = 0;
  private memo?: { generation: number; value: Promise<TodoAttention> };
  private readonly todoReads = new Map<string, Promise<unknown>>();
  private readonly owners = new Map<string, Promise<boolean>>();
  private readonly listeners = new Set<() => void>();
  private notifyTimer?: ReturnType<typeof setTimeout>;

  constructor(private readonly deps: Deps) {}

  /** Current inventory; joins an in-flight recompute for the same generation. */
  async read(): Promise<TodoAttention> {
    await this.start();
    const generation = this.generation;
    if (this.memo?.generation !== generation) {
      const value = this.compute();
      this.memo = { generation, value };
      value.catch(() => {
        if (this.memo?.value === value) this.memo = undefined;
      });
    }
    return this.memo.value;
  }

  /** Called (coalesced) after any change that may alter the inventory. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    void this.start().catch(error => console.warn('[TodoAttention] Change feed unavailable:', error));
    return () => {
      this.listeners.delete(listener);
    };
  }

  private start(): Promise<void> {
    this.started ??= (async () => {
      subscribeSessionTodoChanges((todoPath?: string) => {
        if (typeof todoPath === 'string') {
          this.todoReads.delete(`list\0${todoPath}`);
          this.todoReads.delete(`summary\0${todoPath}`);
        } else {
          this.todoReads.clear();
        }
        this.invalidate();
      });
      setActiveSessionsChangeCallback(() => this.invalidate());
      subscribeToGlobalSessionEvents((_sessionId, _employeeId, event) => {
        if (typeof event.type === 'string' && APPROVAL_EVENT.test(event.type)) this.invalidate();
      });
      for (const namespace of TASK_NAMESPACES) {
        await this.deps.storage.subscribeNamespace(namespace, () => this.invalidate());
      }
    })();
    this.started.catch(() => {
      this.started = undefined;
    });
    return this.started;
  }

  private invalidate(): void {
    this.generation++;
    if (this.notifyTimer || !this.listeners.size) return;
    this.notifyTimer = setTimeout(() => {
      this.notifyTimer = undefined;
      for (const listener of this.listeners) listener();
    }, CHANGE_DEBOUNCE_MS);
  }

  private todoRead<T>(kind: 'list' | 'summary', employeeId: string, sessionId: string, read: () => Promise<T>): Promise<T> {
    const key = `${kind}\0${path.join(this.deps.todos.getSessionPath(employeeId, sessionId), 'todo-list.json')}`;
    let value = this.todoReads.get(key) as Promise<T> | undefined;
    if (!value) {
      value = read();
      this.todoReads.set(key, value);
      value.catch(() => {
        if (this.todoReads.get(key) === value) this.todoReads.delete(key);
      });
    }
    return value;
  }

  /** A chat's owning employee never changes; only confirmed owners are cached. */
  private ownsConversation(employeeId: string, sessionId: string): Promise<boolean> {
    const key = `${employeeId}\0${sessionId}`;
    const cached = this.owners.get(key);
    if (cached) return cached;
    const value = this.deps.conversations.getConversationById(sessionId, employeeId, {
      includeMessages: false, includeToolExecutions: false, includeFullToolData: false,
    }).then(conversation => conversation?.employeeId === employeeId);
    value.then(owned => { if (owned) this.owners.set(key, value); }, () => undefined);
    return value;
  }

  private async compute(): Promise<TodoAttention> {
    const { approvals, tasks: taskService, todos } = this.deps;
    await approvals.ensureStorageLoaded();
    const sessions = getActiveProviderInvocations();
    const candidates = new Map<string, TodoCandidate>();
    const excludedSessions = new Set(sessions.filter(session =>
      session.pausedByUser || session.prewarm || (session.status !== 'stopped' && session.status !== 'ended'))
      .map(session => session.sessionId));
    const pendingManualInput = new Set(sessions.filter(session =>
      session.pausedAction?.type === 'manual' && session.pausedAction.status === 'pending')
      .map(session => session.sessionId));
    for (const session of sessions) {
      if (!session.sessionId || !session.employeeId || excludedSessions.has(session.sessionId)) continue;
      candidates.set(session.sessionId, {
        sessionId: session.sessionId, employeeId: session.employeeId, taskId: session.taskId,
        taskName: session.title,
      });
    }
    const tasks = await taskService.listTasks({ includeLatestRuns: false });
    const reviewChats: TodoCandidate[] = [];
    // Durable p1_system waits: listed as "waiting on X" (paused tasks are never stuck).
    const waitingChats: TodoAttention['waitingChats'] = [];
    for (const task of tasks) {
      const employeeId = getTaskDefinitionEmployeeId(task);
      const primarySessionId = task.chatSessionId || task.latestRunChatSessionId;
      for (const sessionId of [task.chatSessionId, task.latestRunChatSessionId]) {
        if (typeof sessionId !== 'string' || !sessionId || !employeeId) continue;
        if (task.status === 'ready_for_review') {
          excludedSessions.add(sessionId);
          if (sessionId === primarySessionId && !reviewChats.some(row => row.taskId === task.id)) {
            reviewChats.push({ sessionId, employeeId, taskId: task.id, taskName: task.name, ticketId: task.ticketId });
          }
          continue;
        }
        const wait = task.waitingCondition as
          { type?: unknown; label?: unknown; started_at?: unknown; deadline_at?: unknown } | null | undefined;
        if (task.status === 'paused' && wait?.type === 'wait_until' &&
            sessionId === primarySessionId && !waitingChats.some(row => row.taskId === task.id)) {
          const iso = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? new Date(value).toISOString() : undefined;
          waitingChats.push({ sessionId, employeeId, taskId: task.id, taskName: task.name, ticketId: task.ticketId,
            waitingOn: typeof wait.label === 'string' && wait.label ? wait.label : task.waitingReason || 'a condition',
            since: iso(wait.started_at), deadlineAt: iso(wait.deadline_at) });
        }
        if (task.status === 'completed' || task.status === 'paused'
          || (sessionId === task.latestRunChatSessionId && task.latestRunStatus === 'cancelled')) {
          excludedSessions.add(sessionId);
          continue;
        }
        candidates.set(sessionId, {
          sessionId, employeeId, taskId: task.id, taskName: task.name, ticketId: task.ticketId,
        });
      }
    }
    // A ready task with no real todos (or only cancelled todos) has no work to review.
    const reviewable: TodoCandidate[] = [];
    for (let offset = 0; offset < reviewChats.length; offset += 16) {
      const batch = await Promise.all(reviewChats.slice(offset, offset + 16).map(async candidate => {
        const items = await this.todoRead('list', candidate.employeeId, candidate.sessionId,
          () => todos.list(candidate.employeeId, candidate.sessionId));
        return items.some(item => (!item.type || item.type === 'todo') && item.status !== 'cancelled') ? candidate : null;
      }));
      for (const candidate of batch) if (candidate) reviewable.push(candidate);
    }
    const openTodoChats: TodoAttention['openTodoChats'] = [];
    const eligible = [...candidates.values()].filter(({ sessionId }) =>
      !excludedSessions.has(sessionId) && !pendingManualInput.has(sessionId) && !wasSessionUserCancelled(sessionId));
    for (let offset = 0; offset < eligible.length; offset += 16) {
      await Promise.all(eligible.slice(offset, offset + 16).map(async candidate => {
        const { sessionId, employeeId } = candidate;
        const todo = await this.todoRead('summary', employeeId, sessionId, () => todos.getSummary(employeeId, sessionId));
        const openTodoCount = todo.unresolvedItems.filter(item => item.type !== 'message').length;
        if (!openTodoCount || approvals.listPendingApprovalsForSession(sessionId)
          .some(entry => entry.employeeId === employeeId && entry.pausedType === 'manual')) return;
        if (!await this.ownsConversation(employeeId, sessionId)) return;
        openTodoChats.push({ ...candidate, openTodoCount });
      }));
    }
    return { openTodoChats, reviewChats: reviewable, waitingChats };
  }
}

/** Only rows inside the reader's authorized scope leave the device. */
export function scopeTodoAttention(
  attention: TodoAttention,
  canDeliver: (sessionId: string, employeeId: string) => boolean
): TodoAttention {
  return {
    openTodoChats: attention.openTodoChats.filter(row => canDeliver(row.sessionId, row.employeeId)),
    reviewChats: attention.reviewChats.filter(row => canDeliver(row.sessionId, row.employeeId)),
    waitingChats: attention.waitingChats.filter(row => canDeliver(row.sessionId, row.employeeId)),
  };
}
