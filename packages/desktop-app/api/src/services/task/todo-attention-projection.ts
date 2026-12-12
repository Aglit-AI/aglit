import { createHash } from 'node:crypto';
import * as path from 'node:path';

import type { SessionTodoItem } from '@aglit-ai/types';

import { subscribeSessionTodoChanges } from '@aglit-ai/runtime-api/node/conversations/session-todo-store';
import {
  getActiveProviderInvocations,
  setActiveSessionsChangeCallback,
  subscribeToGlobalSessionEvents,
  wasSessionUserCancelled,
} from '../chat/chat-orchestrator-service';
import type { ChatHistoryService } from '../chat/chat-history-service';
import type { SessionTodoService } from '../chat/session-todo-service';
import { readCurrentTodoEscalation, STALLED_TODO_REASON_PREFIX } from '../chat/pending-todo-follow-up';
import type { FileStorageManager } from '../core/file-storage-manager';
import type { PausedToolService } from '../../runtime/desktop-approvals';
import { readSessionTerminalReason } from '../../runtime/desktop-conversation-lifecycle';
import { getTaskDefinitionEmployeeId } from './task-definition-contract';
import type { TaskService } from './task-service';

type TodoCandidate = {
  sessionId: string; employeeId: string; taskId?: string; taskName?: string; ticketId?: string;
  raisedAt?: string; finishedAt?: string;
  stopReason?: 'reminder' | 'reassignment';
  waitingForResource?: 'pipeline' | 'shared';
};
/** A to-do as a Notifications card shows it (text trimmed; proof kept as references only). */
export type AttentionTodo = Pick<SessionTodoItem,
  'id' | 'content' | 'status' | 'type' | 'completedAt' | 'completionSummary' | 'proof'>;
/**
 * What a card shows without another read: the Employee's latest reply and its to-dos.
 * Absent fields mean the device did not include them (old device, failed or slow read,
 * frame budget); the client then reads them itself.
 */
type CardDetail = { lastReply?: string; lastReplyTruncated?: boolean; lastReplyAt?: string; reviewReply?: true };
export type TodoAttention = {
  openTodoChats: Array<TodoCandidate & CardDetail & { openTodoCount: number; approvalRevision?: string; openTodos?: AttentionTodo[] }>;
  reviewChats: Array<TodoCandidate & CardDetail & { todos?: AttentionTodo[] }>;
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
const READ_CACHE_MAX_ENTRIES = 512;
const READ_CACHE_IDLE_MS = 10 * 60_000;
// Card details must not hold the inventory back: a slower read joins a later frame.
const REPLY_READ_WAIT_MS = 1_500;
const REPLY_MAX_CHARS = 4_000;
const CARD_TODO_LIMIT = 30;
const OPEN_TODO_LIMIT = 8;
const validTimestamp = (value: unknown) => {
  if (typeof value !== 'string' && typeof value !== 'number' && !(value instanceof Date)) return undefined;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
};
/**
 * A pause the runtime made, leaving work unfinished: stopped after a to-do reminder, or a
 * reassignment that has not reached its destination. A completed reassignment continues
 * on the destination, which shows it there.
 */
function systemStopReason(
  task: { waitingReason?: string | null; reassignment?: unknown; todoReminderPauseSessionId?: string },
  sessionId: string
): TodoCandidate['stopReason'] {
  const reason = task.waitingReason ?? '';
  if (reason.startsWith(STALLED_TODO_REASON_PREFIX)) {
    // An earlier run may point at a different chat. Only the recorded
    // reminder session can resume this pause. Older records lack that field.
    if (task.todoReminderPauseSessionId && task.todoReminderPauseSessionId !== sessionId) return undefined;
    return 'reminder';
  }
  if (!reason.startsWith('Reassigning task: ') && reason !== 'Task reassignment recovery') return undefined;
  return (task.reassignment as { status?: unknown } | null | undefined)?.status === 'completed' ? undefined : 'reassignment';
}
// Clients reject frames over 2 MiB; details stop well before that.
const DETAIL_BUDGET_CHARS = 900_000;
const replyKey = (employeeId: string, sessionId: string, review = false) =>
  `${review ? 'review' : 'latest'}\0${employeeId}\0${sessionId}`;

const clip = (value: string | undefined, max: number) =>
  value && value.length > max ? `${value.slice(0, max - 1)}…` : value;
function cardTodo(item: Pick<SessionTodoItem, 'id' | 'content' | 'status' | 'type'> & Partial<SessionTodoItem>): AttentionTodo {
  const { id, status, type, completedAt, proof } = item;
  return {
    id, content: clip(item.content, 600) ?? '', status, type, completedAt,
    ...(item.completionSummary ? { completionSummary: clip(item.completionSummary, 1_200) } : {}),
    ...(proof ? { proof: { ...proof, description: clip(proof.description, 600) } } : {}),
  };
}
function messageText(content: unknown): string {
  if (typeof content === 'string') return content.trim();
  if (!Array.isArray(content)) return '';
  return content.map(part => part && typeof part === 'object' && (part as { type?: unknown }).type === 'text'
    && typeof (part as { text?: unknown }).text === 'string' ? (part as { text: string }).text : '')
    .join('').trim();
}
type CachedRead<T> = { value: Promise<T>; pending: boolean; touched: number };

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
  /** The memo whose computation has finished; equal to memo.value once it settles. */
  private settledMemo?: Promise<TodoAttention>;
  /** Rows without card details (no reply reads): enough to count, and much cheaper. */
  private rowsMemo?: { generation: number; value: Promise<TodoAttention> };
  private readonly todoReads = new Map<string, CachedRead<unknown>>();
  private readonly owners = new Map<string, CachedRead<boolean>>();
  private readonly replies = new Map<string, CachedRead<{ text: string; at?: string } | null>>();
  private readonly listeners = new Set<() => void>();
  private notifyTimer?: ReturnType<typeof setTimeout>;
  /** Chats on the last computed cards; only their messages change a card (its reply). */
  private shownSessions = new Set<string>();

  constructor(private readonly deps: Deps) {}

  /** Current inventory; joins an in-flight recompute for the same generation. */
  async read(): Promise<TodoAttention> {
    await this.start();
    const generation = this.generation;
    if (this.memo?.generation !== generation) {
      const value = this.compute();
      this.memo = { generation, value };
      value.then(result => {
        if (this.memo?.value !== value) return;
        this.settledMemo = value;
        this.shownSessions = new Set([...result.openTodoChats, ...result.reviewChats, ...result.waitingChats]
          .map(row => row.sessionId));
      }, () => undefined);
      value.catch(() => {
        if (this.memo?.value === value) this.memo = undefined;
      });
    }
    return this.memo.value;
  }

  /** Whether read() would answer at once with the inventory for the current state. */
  isReady(): boolean {
    return this.memo !== undefined && this.memo.generation === this.generation && this.settledMemo === this.memo.value;
  }

  /**
   * The same rows as read() without the Employee's latest reply on each card. Reply reads
   * dominate a cold inventory, so this lets a reader show counts before the cards load.
   */
  async readRows(): Promise<TodoAttention> {
    await this.start();
    const generation = this.generation;
    if (this.rowsMemo?.generation !== generation) {
      const value = this.compute(false);
      this.rowsMemo = { generation, value };
      value.catch(() => {
        if (this.rowsMemo?.value === value) this.rowsMemo = undefined;
      });
    }
    return this.rowsMemo.value;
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
      subscribeToGlobalSessionEvents((sessionId, _employeeId, event) => {
        // Any event of a chat can change its latest reply; the next frame re-reads it.
        if (typeof sessionId === 'string') {
          for (const key of this.replies.keys()) if (key.endsWith(`\0${sessionId}`)) this.replies.delete(key);
        }
        // A message alone never adds or removes a card (rows come from tasks, to-dos, runs
        // and approvals); it only changes the reply of a card already shown. Running chats
        // are never shown, so their message stream must not recompute the inventory.
        const shownMessage = event.type === 'message_added' && typeof sessionId === 'string' &&
          this.shownSessions.has(sessionId);
        if (typeof event.type === 'string' &&
          (APPROVAL_EVENT.test(event.type) || event.type === 'session_finalized' || shownMessage)) this.invalidate();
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

  private pruneReads<T>(cache: Map<string, CachedRead<T>>, keep?: ReadonlySet<string>): void {
    const now = Date.now();
    for (const [key, entry] of cache) {
      if (!entry.pending && (now - entry.touched > READ_CACHE_IDLE_MS || keep && !keep.has(key)))
        cache.delete(key);
    }
  }

  private cachedRead<T>(
    cache: Map<string, CachedRead<T>>, key: string, read: () => Promise<T>,
    retain: (value: T) => boolean = () => true
  ): Promise<T> {
    const cached = cache.get(key);
    if (cached) {
      cached.touched = Date.now();
      cache.delete(key); cache.set(key, cached);
      return cached.value;
    }
    // Evict only settled entries; never replace an in-flight occurrence.
    for (const [oldKey, entry] of cache) {
      if (cache.size < READ_CACHE_MAX_ENTRIES) break;
      if (!entry.pending) cache.delete(oldKey);
    }
    if (cache.size >= READ_CACHE_MAX_ENTRIES) return read();
    const entry: CachedRead<T> = { value: read(), pending: true, touched: Date.now() };
    cache.set(key, entry);
    entry.value.then(value => {
      entry.pending = false;
      if (!retain(value) && cache.get(key) === entry) cache.delete(key);
    }, () => {
      entry.pending = false;
      if (cache.get(key) === entry) cache.delete(key);
    });
    return entry.value;
  }

  private todoKey(kind: 'list' | 'summary', employeeId: string, sessionId: string): string {
    return `${kind}\0${path.join(this.deps.todos.getSessionPath(employeeId, sessionId), 'todo-list.json')}`;
  }

  private todoRead<T>(kind: 'list' | 'summary', employeeId: string, sessionId: string, read: () => Promise<T>): Promise<T> {
    return this.cachedRead(this.todoReads, this.todoKey(kind, employeeId, sessionId), read) as Promise<T>;
  }

  /** A chat's owning employee never changes; only confirmed owners are cached. */
  private ownsConversation(employeeId: string, sessionId: string): Promise<boolean> {
    return this.cachedRead(this.owners, `${employeeId}\0${sessionId}`, () =>
      this.deps.conversations.getConversationById(sessionId, employeeId, {
        includeMessages: false, includeToolExecutions: false, includeFullToolData: false,
      }).then(conversation => conversation?.employeeId === employeeId), owned => owned);
  }

  /** The Employee's latest visible reply; null when the chat has none. */
  private latestReply(employeeId: string, sessionId: string, review: boolean): Promise<{ text: string; at?: string } | null> {
    return this.cachedRead(this.replies, replyKey(employeeId, sessionId, review), async () => {
      const conversation = await this.deps.conversations.getConversationById(sessionId, employeeId, {
        includeMessages: true, includeToolExecutions: false, includeFullToolData: false,
        compactHistory: true, messageLimit: 20, messageOffset: 0,
      });
      if (conversation?.employeeId !== employeeId) throw new Error('Chat owner changed');
      const messages = conversation.messages ?? [];
      let legacyReply: { text: string; at?: string } | null = null;
      for (let index = messages.length - 1; index >= 0; index -= 1) {
        const message = messages[index] as { role?: string; hidden?: boolean; messageType?: string; content?: unknown;
          timestamp?: unknown; createdAt?: unknown; metadata?: Record<string, unknown> };
        if (review && message?.role === 'user') return legacyReply;
        if (message?.role !== 'assistant' || message.hidden || (message.messageType && message.messageType !== 'message')) continue;
        const metadata = message.metadata;
        const isFinal = metadata?.fromProviderFinalAnswer === true;
        const isCodex = metadata?.provider === 'codex' || (typeof metadata?.providerItemId === 'string' &&
          typeof metadata.messageId === 'string' && metadata.messageId.includes(':codex:'));
        if (review && (metadata?.source === 'todo_completed' || metadata?.fromTodoCompletedTool === true ||
          (isCodex && !isFinal))) continue;
        const text = messageText(message.content);
        if (!text) continue;
        // When the Employee last spoke: the card's age.
        const stamp = message.timestamp ?? message.createdAt;
        const time = typeof stamp === 'number' || typeof stamp === 'string' ? new Date(stamp) : null;
        const reply = { text, ...(time && !Number.isNaN(time.getTime()) ? { at: time.toISOString() } : {}) };
        if (!review || isFinal) return reply;
        legacyReply ??= reply;
      }
      // An older page may still hold the reply; let the client page through it.
      if (conversation.sessionContext?.hasOlderMessages) throw new Error('Reply is on an older page');
      return legacyReply;
    });
  }

  /** Latest reply within a short wait; a slower read refreshes followers when it lands. */
  private async replyDetail(employeeId: string, sessionId: string, review = false): Promise<CardDetail> {
    const read = this.latestReply(employeeId, sessionId, review);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = Symbol('late');
    try {
      const reply = await Promise.race([read, new Promise<typeof late>(resolve => {
        timer = setTimeout(() => resolve(late), REPLY_READ_WAIT_MS);
      })]);
      if (reply === late) {
        read.then(() => this.invalidate(), () => undefined);
        return {};
      }
      const text = reply?.text ?? '';
      return { lastReply: clip(text, REPLY_MAX_CHARS), ...(review ? { reviewReply: true } : {}),
        ...(text.length > REPLY_MAX_CHARS ? { lastReplyTruncated: true } : {}),
        ...(reply?.at ? { lastReplyAt: reply.at } : {}) };
    } catch {
      return {};
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async compute(details = true): Promise<TodoAttention> {
    const { approvals, tasks: taskService, todos } = this.deps;
    await approvals.ensureStorageLoaded();
    const tasks = await taskService.listTasks({ includeLatestRuns: false });
    const sessionGeneration = this.generation;
    const sessions = getActiveProviderInvocations();
    const candidates = new Map<string, TodoCandidate>();
    const reviewBlockers = (snapshots: typeof sessions) => {
      const blockedSessions = new Set<string>();
      const runningTasks = new Set<string>();
      for (const session of snapshots) {
        const running = !session.prewarm && session.status !== 'stopped' && session.status !== 'ended';
        if (session.sessionId && (running || session.pausedByUser || session.prewarm)) blockedSessions.add(session.sessionId);
        if (running && session.taskId) runningTasks.add(session.taskId);
      }
      return { blockedSessions, runningTasks };
    };
    const blockers = reviewBlockers(sessions);
    const excludedSessions = new Set(blockers.blockedSessions);
    const systemStoppedSessions = new Set<string>();
    const reviewBlocked = (task: (typeof tasks)[number], state: typeof blockers) =>
      state.runningTasks.has(task.id) || [task.chatSessionId, task.latestRunChatSessionId].some(sessionId =>
        typeof sessionId === 'string' && state.blockedSessions.has(sessionId));
    const pendingManualInput = new Set(sessions.filter(session =>
      session.pausedAction?.type === 'manual' && session.pausedAction.status === 'pending')
      .map(session => session.sessionId));
    for (const session of sessions) {
      if (!session.sessionId || !session.employeeId || excludedSessions.has(session.sessionId)) continue;
      const raisedAt = validTimestamp(session.lastActivity);
      const previous = candidates.get(session.sessionId);
      if (previous?.raisedAt && (!raisedAt || previous.raisedAt >= raisedAt)) continue;
      candidates.set(session.sessionId, {
        sessionId: session.sessionId, employeeId: session.employeeId, taskId: session.taskId,
        taskName: session.title, raisedAt,
      });
    }
    const reviewChats: TodoCandidate[] = [];
    const reviewTasks = new Map<string, (typeof tasks)[number]>();
    // Durable p1_system waits: listed as "waiting on X".
    const waitingChats: TodoAttention['waitingChats'] = [];
    for (const task of tasks) {
      const employeeId = getTaskDefinitionEmployeeId(task);
      const primarySessionId = task.chatSessionId || task.latestRunChatSessionId;
      const latestRunFinishedAt = validTimestamp(task.latestRunFinishedAt);
      for (const sessionId of new Set([task.chatSessionId, task.latestRunChatSessionId])) {
        if (typeof sessionId !== 'string' || !sessionId || !employeeId) continue;
        // A handoff preserves the original chat and its unfinished checklist.
        // Only the destination owns further work once the transfer has completed.
        // Also exclude the old session added from the invocation history above.
        if (task.reassignment?.status === 'completed') {
          excludedSessions.add(sessionId);
          continue;
        }
        if (task.status === 'ready_for_review') {
          excludedSessions.add(sessionId);
          if (sessionId === primarySessionId && !reviewTasks.has(task.id) && !reviewBlocked(task, blockers)) {
            reviewTasks.set(task.id, task);
            reviewChats.push({ sessionId, employeeId, taskId: task.id, taskName: task.name, ticketId: task.ticketId,
              raisedAt: validTimestamp(task.updatedAt) ?? validTimestamp(task.createdAt),
              finishedAt: sessionId === task.latestRunChatSessionId ? latestRunFinishedAt : undefined });
          }
          continue;
        }
        const wait = task.waitingCondition as
          { type?: unknown; label?: unknown; started_at?: unknown; deadline_at?: unknown; resource_key?: unknown } | null | undefined;
        if (task.status === 'paused' && wait?.type === 'wait_until' &&
            sessionId === primarySessionId && !waitingChats.some(row => row.taskId === task.id)) {
          const iso = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? new Date(value).toISOString() : undefined;
          waitingChats.push({ sessionId, employeeId, taskId: task.id, taskName: task.name, ticketId: task.ticketId,
            waitingOn: typeof wait.label === 'string' && wait.label ? wait.label : task.waitingReason || 'a condition',
            since: iso(wait.started_at), deadlineAt: iso(wait.deadline_at) });
        }
        // Only the runtime's own stops stay in Stopped work; a person's stop, pause, wait
        // or question does not. A later message must not hide work that is still stopped.
        const stopReason = task.status === 'paused' && !wait && !task.nextRunAt ? systemStopReason(task, sessionId) : undefined;
        if (stopReason) systemStoppedSessions.add(sessionId);
        const stalledAt = stopReason
          ? readCurrentTodoEscalation(todos.getSessionPath(employeeId, sessionId))
          : undefined;
        if (task.status === 'completed' || task.status === 'cancelled' || (task.status === 'paused' && !stopReason)
          || (sessionId === task.latestRunChatSessionId && task.latestRunStatus === 'cancelled')) {
          excludedSessions.add(sessionId);
          continue;
        }
        // Resource admission leaves a task active. Keep its open work visible,
        // but do not suggest the previous chat or a different run is queued.
        const resource = task.waitingResourceKey;
        const waitingForResource = task.status === 'active' && sessionId === primarySessionId &&
          wait?.type === 'resource_available' && resource && wait.resource_key === resource
          ? (resource.startsWith('pipeline-unblock:') ? 'pipeline' : 'shared')
          : undefined;
        candidates.set(sessionId, {
          sessionId, employeeId, taskId: task.id, taskName: task.name, ticketId: task.ticketId,
          stopReason, waitingForResource,
          raisedAt: (stalledAt === undefined ? undefined : new Date(stalledAt).toISOString()) ??
            (stopReason ? validTimestamp(task.updatedAt) : undefined) ??
            (sessionId === task.latestRunChatSessionId ? latestRunFinishedAt : undefined) ??
            candidates.get(sessionId)?.raisedAt ?? validTimestamp(task.updatedAt) ?? validTimestamp(task.createdAt),
        });
      }
    }
    const eligible = [...candidates.values()].filter(({ sessionId }) =>
      !excludedSessions.has(sessionId) && !pendingManualInput.has(sessionId) && !wasSessionUserCancelled(sessionId));
    this.pruneReads(this.todoReads, new Set([
      ...reviewChats.map(row => this.todoKey('list', row.employeeId, row.sessionId)),
      ...eligible.map(row => this.todoKey('summary', row.employeeId, row.sessionId)),
    ]));
    this.pruneReads(this.owners, new Set(eligible.map(row => `${row.employeeId}\0${row.sessionId}`)));
    this.pruneReads(this.replies, new Set([
      ...reviewChats.map(row => replyKey(row.employeeId, row.sessionId, true)),
      ...eligible.map(row => replyKey(row.employeeId, row.sessionId)),
    ]));
    let budget = DETAIL_BUDGET_CHARS;
    const withinBudget = <T extends object>(detail: T): T | Record<string, never> => {
      const size = JSON.stringify(detail).length;
      if (size > budget) return {};
      budget -= size;
      return detail;
    };
    // A ready task with no real todos (or only cancelled todos) has no work to review.
    const reviewable: TodoAttention['reviewChats'] = [];
    for (let offset = 0; offset < reviewChats.length; offset += 16) {
      const batch = await Promise.all(reviewChats.slice(offset, offset + 16).map(async candidate => {
        const [items, reply] = await Promise.all([
          this.todoRead('list', candidate.employeeId, candidate.sessionId,
            () => todos.list(candidate.employeeId, candidate.sessionId)),
          details ? this.replyDetail(candidate.employeeId, candidate.sessionId, true) : Promise.resolve<CardDetail>({}),
        ]);
        const checklist = items.filter(item => !item.type || item.type === 'todo');
        if (!checklist.some(item => item.status !== 'cancelled')) return null;
        return { candidate, reply, checklist };
      }));
      // Budget in queue order, so the first cards are the ones that render at once.
      for (const entry of batch) {
        if (!entry) continue;
        const detail = withinBudget({
          ...entry.reply,
          ...(entry.checklist.length <= CARD_TODO_LIMIT ? { todos: entry.checklist.map(cardTodo) } : {}),
        });
        const finishedAt = entry.checklist.reduce<string | undefined>((latest, item) => {
          const at = item.status === 'completed' ? item.completedAt : undefined;
          return at && Number.isFinite(Date.parse(at)) && (!latest || Date.parse(at) > Date.parse(latest)) ? at : latest;
        }, undefined);
        reviewable.push({ ...entry.candidate,
          finishedAt: entry.candidate.finishedAt ?? finishedAt ?? entry.reply.lastReplyAt, ...detail });
      }
    }
    const openTodoChats: TodoAttention['openTodoChats'] = [];
    for (let offset = 0; offset < eligible.length; offset += 16) {
      await Promise.all(eligible.slice(offset, offset + 16).map(async candidate => {
        const { sessionId, employeeId } = candidate;
        const todo = await this.todoRead('summary', employeeId, sessionId, () => todos.getSummary(employeeId, sessionId));
        const openTodoCount = todo.unresolvedItems.filter(item => item.type !== 'message').length;
        if (!openTodoCount) return;
        const pending = approvals.listPendingApprovalsForSession(sessionId)
          .filter(entry => entry.employeeId === employeeId);
        if (pending.some(entry => entry.pausedType === 'manual')) return;
        if (!await this.ownsConversation(employeeId, sessionId)) return;
        const open = todo.unresolvedItems.filter(item => item.type !== 'message' && item.status !== 'cancelled');
        const detail = withinBudget({
          ...(details ? await this.replyDetail(employeeId, sessionId) : {}),
          openTodos: open.slice(0, OPEN_TODO_LIMIT).map(cardTodo),
        });
        // A tool request can outlive its provider. Send only a change marker on
        // the scoped row. The oversight endpoint still owns all request details.
        const approvalRevision = pending.length
          ? createHash('sha256').update(JSON.stringify(pending.map(entry => entry.id).sort())).digest('hex')
          : undefined;
        openTodoChats.push({ ...candidate, openTodoCount, approvalRevision, ...detail });
      }));
    }
    const latestBlockers = (reviewable.length || openTodoChats.length) && sessionGeneration !== this.generation
      ? reviewBlockers(getActiveProviderInvocations()) : blockers;
    return {
      openTodoChats: openTodoChats.filter(({ sessionId, employeeId }) => {
        if (latestBlockers.blockedSessions.has(sessionId) || wasSessionUserCancelled(sessionId)) return false;
        const terminalReason = readSessionTerminalReason(sessionId, employeeId, todos.getSessionPath(employeeId, sessionId));
        return terminalReason !== 'cancelled' && (terminalReason !== 'stopped' || systemStoppedSessions.has(sessionId));
      }),
      reviewChats: reviewable.filter(row => {
        const task = row.taskId ? reviewTasks.get(row.taskId) : undefined;
        return task && !reviewBlocked(task, latestBlockers);
      }),
      waitingChats,
    };
  }
}

/** Only rows inside the reader's authorized scope leave the device. */
export async function scopeTodoAttention(
  attention: TodoAttention,
  canDeliver: (sessionId: string, employeeId: string) => Promise<boolean>
): Promise<TodoAttention> {
  const filter = async <T extends { sessionId: string; employeeId: string }>(rows: T[]) => {
    const allowed = await Promise.all(rows.map(row => canDeliver(row.sessionId, row.employeeId)));
    return rows.filter((_, index) => allowed[index]);
  };
  const [openTodoChats, reviewChats, waitingChats] = await Promise.all([
    filter(attention.openTodoChats), filter(attention.reviewChats), filter(attention.waitingChats),
  ]);
  return { openTodoChats, reviewChats, waitingChats };
}
