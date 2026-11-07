import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { inject, singleton } from 'tsyringe';

import type {
  SessionTodoItem,
  SessionTodoItemStatus,
  SessionTodoItemType,
  SessionTodoProof,
} from '@aglit-ai/types';

import { FileStorageManager } from '../core/file-storage-manager';
import { resolveSessionPath } from '@aglit-ai/runtime-api/node/conversations/session-path-resolver';
import { stripPastedTags } from '@aglit-ai/runtime-api/node/conversations/history-text-utils';

interface TodoListFile {
  items: SessionTodoItem[];
  nextOrder: number;
  originalAcceptance?: { itemIds: string[]; capturedAt: string };
  canCaptureOriginal?: boolean;
}

const TODO_FILENAME = 'todo-list.json';

/**
 * Summary of todo list status
 */
export interface TodoListSummary {
  total: number;
  pending: number;
  inProgress: number;
  processing: number;
  completed: number;
  cancelled: number;
  allResolved: boolean;
  unresolvedIds: string[];
  unresolvedItems: Array<{
    id: string;
    content: string;
    status: SessionTodoItemStatus;
    type?: SessionTodoItemType;
    order?: number;
  }>;
}

/**
 * Result of checking if session can be finalized
 */
export interface TodoCompletionCheck {
  canFinalize: boolean;
  summary: TodoListSummary;
  error?: string;
  unresolvedMessage?: string;
}

/**
 * Service for managing session todo items.
 * Handles both queued messages (type='message') and tasks (type='todo').
 * All items are displayed in FIFO order with proof of completion.
 */
@singleton()
export class SessionTodoService {
  constructor(@inject('StorageManager') private storageManager: FileStorageManager) {}

  getSessionPath(employeeId: string, sessionId: string): string {
    return resolveSessionPath(this.storageManager, { employeeId, sessionId, ensureDirectory: false });
  }

  private getTodoPath(employeeId: string, sessionId: string): string {
    const sessionPath = this.getSessionPath(employeeId, sessionId);
    return path.join(sessionPath, TODO_FILENAME);
  }

  private async loadTodoList(todoPath: string): Promise<TodoListFile> {
    try {
      const data = await fs.promises.readFile(todoPath, 'utf-8');
      const parsed = JSON.parse(data) as TodoListFile;
      if (!parsed || !Array.isArray(parsed.items)) {
        return { items: [], nextOrder: 0 };
      }
      const sanitizedItems = parsed.items.map(item => ({
        ...item,
        content: stripPastedTags(item.content ?? '').trim(),
      }));
      return {
        items: sanitizedItems,
        nextOrder: parsed.nextOrder ?? sanitizedItems.length,
        ...(parsed.originalAcceptance ? { originalAcceptance: parsed.originalAcceptance } : {}),
        canCaptureOriginal: !parsed.originalAcceptance && !sanitizedItems.some(item => item.type === 'todo'),
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.warn('⚠️ [SessionTodo] Failed to load todo file:', error);
      }
      return { items: [], nextOrder: 0, canCaptureOriginal: (error as NodeJS.ErrnoException).code === 'ENOENT' };
    }
  }

  private async saveTodoList(todoPath: string, todoList: TodoListFile): Promise<void> {
    const { canCaptureOriginal: _captureState, ...persisted } = todoList;
    const serialized = JSON.stringify(persisted, null, 2);
    await fs.promises.mkdir(path.dirname(todoPath), { recursive: true });
    await fs.promises.writeFile(todoPath, serialized, 'utf-8');
  }

  /**
   * List all items in FIFO order
   */
  async list(employeeId: string, sessionId: string): Promise<SessionTodoItem[]> {
    const todoPath = this.getTodoPath(employeeId, sessionId);
    const todoList = await this.loadTodoList(todoPath);
    return todoList.items.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  }

  /**
   * Remove legacy scheduler control messages that were persisted in the session queue before
   * task recovery/progress dispatch became durable. This deliberately matches only message items;
   * user-authored todos are never eligible for compaction even if their text is similar.
   */
  async discardMessagesMatchingPrefixes(
    employeeId: string,
    sessionId: string,
    prefixes: string[]
  ): Promise<number> {
    const normalizedPrefixes = prefixes.map(prefix => prefix.trim()).filter(Boolean);
    if (normalizedPrefixes.length === 0) return 0;

    const todoPath = this.getTodoPath(employeeId, sessionId);
    const todoList = await this.loadTodoList(todoPath);
    const retained = todoList.items.filter(item => {
      if (item.type !== 'message') return true;
      const content = item.content?.trimStart() ?? '';
      return !normalizedPrefixes.some(prefix => content.startsWith(prefix));
    });
    const discarded = todoList.items.length - retained.length;
    if (discarded === 0) return 0;

    todoList.items = retained;
    await this.saveTodoList(todoPath, todoList);
    return discarded;
  }

  hasUnresolvedTodosSync(employeeId: string, sessionId: string): boolean {
    const todoPath = this.getTodoPath(employeeId, sessionId);
    try {
      const data = fs.readFileSync(todoPath, 'utf-8');
      const parsed = JSON.parse(data) as Partial<TodoListFile> | null;
      const items = Array.isArray(parsed?.items) ? parsed.items : [];
      return items.some(item => {
        if (!item || item.type !== 'todo') {
          return false;
        }
        return (
          item.status === 'pending' || item.status === 'in_progress' || item.status === 'processing'
        );
      });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.warn('⚠️ [SessionTodo] Failed to synchronously load todo file:', error);
      }
      return false;
    }
  }

  /**
   * Add a queued message (legacy API for backwards compatibility)
   */
  async enqueue(
    employeeId: string,
    sessionId: string,
    content: string,
    metadata?: Record<string, unknown>
  ): Promise<{ item: SessionTodoItem; items: SessionTodoItem[] }> {
    return this.addItem(employeeId, sessionId, content, 'message', metadata);
  }

  /**
   * Add a todo item
   */
  async addTodo(
    employeeId: string,
    sessionId: string,
    content: string,
    metadata?: Record<string, unknown>
  ): Promise<{ item: SessionTodoItem; items: SessionTodoItem[] }> {
    return this.addItem(employeeId, sessionId, content, 'todo', metadata);
  }

  /**
   * Add multiple todo items at once
   */
  async addTodos(
    employeeId: string,
    sessionId: string,
    contents: string[]
  ): Promise<{ addedItems: SessionTodoItem[]; allItems: SessionTodoItem[] }> {
    const todoPath = this.getTodoPath(employeeId, sessionId);
    const todoList = await this.loadTodoList(todoPath);
    const now = new Date().toISOString();
    const addedItems: SessionTodoItem[] = [];

    for (const content of contents) {
      const trimmed = stripPastedTags(content).trim();
      if (!trimmed) continue;

      const item: SessionTodoItem = {
        id: crypto.randomUUID(),
        content: trimmed,
        status: 'pending',
        type: 'todo',
        createdAt: now,
        updatedAt: now,
        order: todoList.nextOrder++,
      };

      todoList.items.push(item);
      addedItems.push(item);
    }

    if (todoList.canCaptureOriginal && addedItems.length > 0) {
      todoList.originalAcceptance = { itemIds: addedItems.map(item => item.id), capturedAt: now };
    }
    await this.saveTodoList(todoPath, todoList);

    return {
      addedItems,
      allItems: todoList.items.sort((a, b) => (a.order ?? 0) - (b.order ?? 0)),
    };
  }

  /** Record an observational review and replace accepted proof without changing completion. */
  async recordCompletionProofReview(
    employeeId: string,
    sessionId: string,
    itemId: string,
    expectedCompletedAt: string,
    review: Record<string, unknown>,
    recoveredProof?: SessionTodoProof
  ): Promise<SessionTodoItem | null> {
    const todoPath = this.getTodoPath(employeeId, sessionId);
    const todoList = await this.loadTodoList(todoPath);
    const item = todoList.items.find(candidate => candidate.id === itemId);
    // A delayed reviewer must not overwrite a newer completion or reopen a changed item.
    if (
      !item ||
      item.type !== 'todo' ||
      item.status !== 'completed' ||
      item.completedAt !== expectedCompletedAt
    )
      return null;
    const now = new Date().toISOString();
    const history = Array.isArray(item.metadata?.completionProofReviews)
      ? item.metadata.completionProofReviews
      : [];
    item.metadata = {
      ...item.metadata,
      completionProofReviews: [
        ...history,
        {
          ...review,
          reviewedAt: now,
          ...(recoveredProof ? { previousProof: item.proof, recoveredProof } : {}),
        },
      ].slice(-20),
    };
    if (recoveredProof) item.proof = recoveredProof;
    item.updatedAt = now;
    await this.saveTodoList(todoPath, todoList);
    return item;
  }

  /** Reopen a resolved todo while preserving an auditable reason history. */
  async reopenTodo(
    employeeId: string,
    sessionId: string,
    itemId: string,
    reason: string,
    expectedCompletedAt?: string
  ): Promise<SessionTodoItem | null> {
    const trimmedReason = stripPastedTags(reason).trim();
    if (!trimmedReason) {
      throw new Error('A reopen reason is required');
    }
    const todoPath = this.getTodoPath(employeeId, sessionId);
    const todoList = await this.loadTodoList(todoPath);
    const item = todoList.items.find(candidate => candidate.id === itemId);
    if (!item || item.type !== 'todo') return null;
    if (
      expectedCompletedAt &&
      (item.status !== 'completed' || item.completedAt !== expectedCompletedAt)
    )
      return null;
    if (item.status !== 'completed' && item.status !== 'cancelled') {
      throw new Error(`Todo '${itemId}' is not resolved`);
    }
    const now = new Date().toISOString();
    const previousHistory = Array.isArray(item.metadata?.reopenHistory)
      ? item.metadata.reopenHistory
      : [];
    item.status = 'pending';
    item.updatedAt = now;
    item.reopenedAt = now;
    item.reopenReason = trimmedReason;
    item.metadata = {
      ...item.metadata,
      reopenHistory: [...previousHistory, { reason: trimmedReason, reopenedAt: now }],
    };
    delete item.completedAt;
    delete item.proof;
    delete item.completionSummary;
    delete item.cancelledType;
    delete item.cancelledReason;
    delete item.reasonNotPossible;
    await this.saveTodoList(todoPath, todoList);
    return item;
  }

  /**
   * Add a single item (internal)
   */
  private async addItem(
    employeeId: string,
    sessionId: string,
    content: string,
    type: SessionTodoItemType,
    metadata?: Record<string, unknown>
  ): Promise<{ item: SessionTodoItem; items: SessionTodoItem[] }> {
    const trimmed = stripPastedTags(content).trim();
    if (!trimmed) {
      throw new Error('Content must be non-empty');
    }

    const todoPath = this.getTodoPath(employeeId, sessionId);
    const todoList = await this.loadTodoList(todoPath);
    const now = new Date().toISOString();

    const item: SessionTodoItem = {
      id: crypto.randomUUID(),
      content: trimmed,
      status: 'pending',
      type,
      createdAt: now,
      updatedAt: now,
      order: todoList.nextOrder++,
      ...(metadata ? { metadata } : {}),
    };

    todoList.items.push(item);
    if (type === 'todo' && todoList.canCaptureOriginal) {
      todoList.originalAcceptance = { itemIds: [item.id], capturedAt: now };
    }
    await this.saveTodoList(todoPath, todoList);

    return {
      item,
      items: todoList.items.sort((a, b) => (a.order ?? 0) - (b.order ?? 0)),
    };
  }

  /**
   * Claim next pending message for processing (legacy API)
   */
  async claimNextPending(employeeId: string, sessionId: string): Promise<SessionTodoItem | null> {
    const todoPath = this.getTodoPath(employeeId, sessionId);
    const todoList = await this.loadTodoList(todoPath);

    // Only claim message-type items
    const index = todoList.items.findIndex(
      item => item.status === 'pending' && (item.type === 'message' || !item.type)
    );
    if (index === -1) {
      return null;
    }

    const now = new Date().toISOString();
    todoList.items[index] = {
      ...todoList.items[index],
      status: 'processing',
      updatedAt: now,
    };

    await this.saveTodoList(todoPath, todoList);
    return todoList.items[index];
  }

  /**
   * Mark a message item as pending again (legacy API)
   */
  async markPending(employeeId: string, sessionId: string, itemId: string): Promise<void> {
    await this.updateStatus(employeeId, sessionId, itemId, 'pending');
  }

  /**
   * Mark a message item as completed and remove it (legacy API for messages)
   */
  async markCompleted(employeeId: string, sessionId: string, itemId: string): Promise<void> {
    const todoPath = this.getTodoPath(employeeId, sessionId);
    const todoList = await this.loadTodoList(todoPath);
    const item = todoList.items.find(i => i.id === itemId);

    // For messages, remove them when completed (original behavior)
    if (item && (item.type === 'message' || !item.type)) {
      todoList.items = todoList.items.filter(i => i.id !== itemId);
      await this.saveTodoList(todoPath, todoList);
    }
  }

  /**
   * Mark a todo as in progress
   */
  async markInProgress(
    employeeId: string,
    sessionId: string,
    itemId: string
  ): Promise<SessionTodoItem | null> {
    return this.updateStatus(employeeId, sessionId, itemId, 'in_progress');
  }

  /**
   * Mark a todo as completed with proof (tool execution reference)
   */
  async markTodoDone(
    employeeId: string,
    sessionId: string,
    itemId: string,
    proof: SessionTodoProof | undefined,
    completionSummary: string,
    notes?: string
  ): Promise<SessionTodoItem | null> {
    const todoPath = this.getTodoPath(employeeId, sessionId);
    const todoList = await this.loadTodoList(todoPath);
    const now = new Date().toISOString();

    const item = todoList.items.find(i => i.id === itemId);
    if (!item) return null;

    item.status = 'completed';
    item.updatedAt = now;
    item.completedAt = now;
    item.proof = proof;
    item.completionSummary = completionSummary.trim();
    if (notes) {
      item.metadata = { ...item.metadata, notes };
    }

    await this.saveTodoList(todoPath, todoList);
    return item;
  }

  /**
   * Mark a todo as cancelled with reason and type
   * @deprecated Use markCancelled instead
   */
  async markNotPossible(
    employeeId: string,
    sessionId: string,
    itemId: string,
    reason: string,
    notes?: string
  ): Promise<SessionTodoItem | null> {
    return this.markCancelled(employeeId, sessionId, itemId, 'not_possible', reason, notes);
  }

  /**
   * Mark a todo as cancelled with reason and type
   */
  async markCancelled(
    employeeId: string,
    sessionId: string,
    itemId: string,
    cancelledType: 'not_possible' | 'no_longer_needed' | 'user_cancelled' | 'error' | 'other',
    reason: string,
    notes?: string
  ): Promise<SessionTodoItem | null> {
    const todoPath = this.getTodoPath(employeeId, sessionId);
    const todoList = await this.loadTodoList(todoPath);
    const now = new Date().toISOString();

    const item = todoList.items.find(i => i.id === itemId);
    if (!item) return null;

    item.status = 'cancelled';
    item.updatedAt = now;
    item.completedAt = now;
    item.cancelledType = cancelledType;
    item.cancelledReason = reason;
    // Keep deprecated field for backwards compatibility
    item.reasonNotPossible = reason;
    if (notes) {
      item.metadata = { ...item.metadata, notes };
    }

    await this.saveTodoList(todoPath, todoList);
    return item;
  }

  /**
   * Update item status
   */
  async updateStatus(
    employeeId: string,
    sessionId: string,
    itemId: string,
    status: SessionTodoItemStatus
  ): Promise<SessionTodoItem | null> {
    const todoPath = this.getTodoPath(employeeId, sessionId);
    const todoList = await this.loadTodoList(todoPath);
    const now = new Date().toISOString();

    const item = todoList.items.find(i => i.id === itemId);
    if (!item) return null;

    item.status = status;
    item.updatedAt = now;
    if (status === 'completed' || status === 'cancelled') {
      item.completedAt = now;
    }

    await this.saveTodoList(todoPath, todoList);
    return item;
  }

  /**
   * Get a specific item by ID
   */
  async getItem(
    employeeId: string,
    sessionId: string,
    itemId: string
  ): Promise<SessionTodoItem | null> {
    const items = await this.list(employeeId, sessionId);
    return items.find(i => i.id === itemId) || null;
  }

  /**
   * Get summary of todo list status
   */
  async getSummary(employeeId: string, sessionId: string): Promise<TodoListSummary> {
    const items = await this.list(employeeId, sessionId);

    const pending = items.filter(i => i.status === 'pending');
    const inProgress = items.filter(i => i.status === 'in_progress');
    const processing = items.filter(i => i.status === 'processing');
    const completed = items.filter(i => i.status === 'completed');
    const cancelled = items.filter(i => i.status === 'cancelled');

    // Unresolved = pending, in_progress, or processing
    const unresolvedItems = [...pending, ...inProgress, ...processing];

    return {
      total: items.length,
      pending: pending.length,
      inProgress: inProgress.length,
      processing: processing.length,
      completed: completed.length,
      cancelled: cancelled.length,
      allResolved: unresolvedItems.length === 0,
      unresolvedIds: unresolvedItems.map(i => i.id),
      unresolvedItems: unresolvedItems.map(i => ({
        id: i.id,
        content: i.content,
        status: i.status,
        type: i.type,
        order: i.order,
      })),
    };
  }

  /**
   * Check if session can be finalized (all todos resolved)
   */
  async checkCanFinalize(employeeId: string, sessionId: string): Promise<TodoCompletionCheck> {
    const summary = await this.getSummary(employeeId, sessionId);

    // Filter to only todo-type items for finalization check
    const items = await this.list(employeeId, sessionId);
    const todoItems = items.filter(i => i.type === 'todo');
    const unresolvedTodos = todoItems.filter(
      i => i.status === 'pending' || i.status === 'in_progress' || i.status === 'processing'
    );

    if (unresolvedTodos.length === 0) {
      return {
        canFinalize: true,
        summary,
      };
    }

    const unresolvedList = unresolvedTodos
      .map((item, idx) => `${idx + 1}. [${item.status}] ${item.content} (id: ${item.id})`)
      .join('\n');

    return {
      canFinalize: false,
      summary,
      error: `Cannot finalize: ${unresolvedTodos.length} todo(s) are not resolved.`,
      unresolvedMessage:
        `The following todos must be completed or marked as not possible before finalizing:\n\n${unresolvedList}\n\n` +
        `Use p1_todo with action: "mark_done" to mark each todo as completed (with proof via tool execution) or provide a reason why it cannot be done.\n` +
        `Continue available work. Only after exhausting available paths and needing user help, call p1_system with action: "request_clarification" instead of completing the task.`,
    };
  }
}
