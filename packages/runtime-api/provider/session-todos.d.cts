import type { SessionTodoItem, SessionTodoItemStatus, SessionTodoItemType, SessionTodoProof } from '@aglit-ai/types';
export interface TodoPersistence {
    key(employeeId: string, sessionId: string): string;
    read(key: string): Promise<string>;
    readSync(key: string): string;
    write(key: string, serialized: string, scope: { employeeId: string; sessionId: string }): Promise<void>;
}
export declare function countTodoStatuses(items: Array<{
    status?: string;
}>): {
    total: number;
    pending: number;
    inProgress: number;
    processing: number;
    completed: number;
    cancelled: number;
};
export declare function createTodoItem(id: string, content: string, order: number, now: string, type?: SessionTodoItemType): SessionTodoItem;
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
export declare class SessionTodoService {
    private persistence;
    private uuid;
    constructor(persistence: TodoPersistence, uuid: () => string);
    private getTodoPath;
    private loadTodoList;
    private mutateTodoList;
    /**
     * List all items in FIFO order
     */
    list(employeeId: string, sessionId: string): Promise<SessionTodoItem[]>;
    /**
     * Remove legacy scheduler control messages that were persisted in the session queue before
     * task recovery/progress dispatch became durable. This deliberately matches only message items;
     * user-authored todos are never eligible for compaction even if their text is similar.
     */
    discardMessagesMatchingPrefixes(employeeId: string, sessionId: string, prefixes: string[]): Promise<number>;
    hasUnresolvedTodosSync(employeeId: string, sessionId: string): boolean;
    /**
     * Add a queued message (legacy API for backwards compatibility)
     */
    enqueue(employeeId: string, sessionId: string, content: string, metadata?: Record<string, unknown>): Promise<{
        item: SessionTodoItem;
        items: SessionTodoItem[];
    }>;
    /**
     * Add a todo item
     */
    addTodo(employeeId: string, sessionId: string, content: string, metadata?: Record<string, unknown>): Promise<{
        item: SessionTodoItem;
        items: SessionTodoItem[];
    }>;
    /**
     * Add multiple todo items at once
     */
    addTodos(employeeId: string, sessionId: string, contents: string[]): Promise<{
        addedItems: SessionTodoItem[];
        allItems: SessionTodoItem[];
    }>;
    /** Record an observational review and replace accepted proof without changing completion. */
    recordCompletionProofReview(employeeId: string, sessionId: string, itemId: string, expectedCompletedAt: string, review: Record<string, unknown>, recoveredProof?: SessionTodoProof): Promise<SessionTodoItem | null>;
    /** Reopen a resolved todo while preserving an auditable reason history. */
    reopenTodo(employeeId: string, sessionId: string, itemId: string, reason: string, expectedCompletedAt?: string): Promise<SessionTodoItem | null>;
    /**
     * Add a single item (internal)
     */
    private addItem;
    /**
     * Claim next pending message for processing (legacy API)
     */
    claimNextPending(employeeId: string, sessionId: string): Promise<SessionTodoItem | null>;
    /**
     * Mark a message item as pending again (legacy API)
     */
    markPending(employeeId: string, sessionId: string, itemId: string): Promise<void>;
    /**
     * Mark a message item as completed and remove it (legacy API for messages)
     */
    markCompleted(employeeId: string, sessionId: string, itemId: string): Promise<void>;
    /**
     * Mark a todo as in progress
     */
    markInProgress(employeeId: string, sessionId: string, itemId: string): Promise<SessionTodoItem | null>;
    /**
     * Mark a todo as completed with proof (tool execution reference)
     */
    markTodoDone(employeeId: string, sessionId: string, itemId: string, proof: SessionTodoProof | undefined, completionSummary: string, notes?: string): Promise<SessionTodoItem | null>;
    /**
     * Mark a todo as cancelled with reason and type
     * @deprecated Use markCancelled instead
     */
    markNotPossible(employeeId: string, sessionId: string, itemId: string, reason: string, notes?: string): Promise<SessionTodoItem | null>;
    /**
     * Mark a todo as cancelled with reason and type
     */
    markCancelled(employeeId: string, sessionId: string, itemId: string, cancelledType: 'not_possible' | 'no_longer_needed' | 'user_cancelled' | 'error' | 'other', reason: string, notes?: string): Promise<SessionTodoItem | null>;
    /**
     * Update item status
     */
    updateStatus(employeeId: string, sessionId: string, itemId: string, status: SessionTodoItemStatus): Promise<SessionTodoItem | null>;
    /**
     * Get a specific item by ID
     */
    getItem(employeeId: string, sessionId: string, itemId: string): Promise<SessionTodoItem | null>;
    /**
     * Get summary of todo list status
     */
    getSummary(employeeId: string, sessionId: string): Promise<TodoListSummary>;
    /**
     * Check if session can be finalized (all todos resolved)
     */
    checkCanFinalize(employeeId: string, sessionId: string): Promise<TodoCompletionCheck>;
}
