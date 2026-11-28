"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.SessionTodoService = void 0;
exports.countTodoStatuses = countTodoStatuses;
exports.createTodoItem = createTodoItem;
const conversation_history_cjs_1 = require("./conversation-history.cjs");
const pendingTodoWrites = new Map();
function countTodoStatuses(items) {
    return {
        total: items.length,
        pending: items.filter(item => item.status === 'pending').length,
        inProgress: items.filter(item => item.status === 'in_progress').length,
        processing: items.filter(item => item.status === 'processing').length,
        completed: items.filter(item => item.status === 'completed').length,
        cancelled: items.filter(item => item.status === 'cancelled').length,
    };
}
function createTodoItem(id, content, order, now, type = 'todo') {
    return { id, content, status: 'pending', type, createdAt: now, updatedAt: now, order };
}
/**
 * Service for managing session todo items.
 * Handles both queued messages (type='message') and tasks (type='todo').
 * All items are displayed in FIFO order with proof of completion.
 */
class SessionTodoService {
    persistence;
    uuid;
    constructor(persistence, uuid) {
        this.persistence = persistence;
        this.uuid = uuid;
    }
    getTodoPath(employeeId, sessionId) {
        return this.persistence.key(employeeId, sessionId);
    }
    async loadTodoList(todoPath) {
        try {
            const data = await this.persistence.read(todoPath);
            const parsed = JSON.parse(data);
            if (!parsed || !Array.isArray(parsed.items)) {
                throw new Error('Invalid todo list');
            }
            const sanitizedItems = parsed.items.map(item => ({
                ...item,
                content: (0, conversation_history_cjs_1.stripPastedTags)(item.content ?? '').trim(),
            }));
            return {
                items: sanitizedItems,
                nextOrder: parsed.nextOrder ?? sanitizedItems.length,
            };
        }
        catch (error) {
            if (error.code === 'ENOENT')
                return { items: [], nextOrder: 0 };
            throw error;
        }
    }
    async mutateTodoList(employeeId, sessionId, mutate) {
        const todoPath = this.getTodoPath(employeeId, sessionId);
        const previousWrite = pendingTodoWrites.get(todoPath) ?? Promise.resolve();
        const mutation = previousWrite.then(async () => {
            const todoList = await this.loadTodoList(todoPath);
            return mutate(todoList, () => this.persistence.write(todoPath, JSON.stringify(todoList, null, 2), { employeeId, sessionId }));
        });
        const tail = mutation.catch(() => {});
        pendingTodoWrites.set(todoPath, tail);
        try {
            return await mutation;
        }
        finally {
            if (pendingTodoWrites.get(todoPath) === tail)
                pendingTodoWrites.delete(todoPath);
        }
    }
    /**
     * List all items in FIFO order
     */
    async list(employeeId, sessionId) {
        const todoPath = this.getTodoPath(employeeId, sessionId);
        const todoList = await this.loadTodoList(todoPath);
        return todoList.items.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    }
    /**
     * Remove legacy scheduler control messages that were persisted in the session queue before
     * task recovery/progress dispatch became durable. This deliberately matches only message items;
     * user-authored todos are never eligible for compaction even if their text is similar.
     */
    async discardMessagesMatchingPrefixes(employeeId, sessionId, prefixes) {
        const normalizedPrefixes = prefixes.map(prefix => prefix.trim()).filter(Boolean);
        if (normalizedPrefixes.length === 0)
            return 0;
        return this.mutateTodoList(employeeId, sessionId, async (todoList, save) => {
            const retained = todoList.items.filter(item => {
                if (item.type !== 'message')
                    return true;
                const content = item.content?.trimStart() ?? '';
                return !normalizedPrefixes.some(prefix => content.startsWith(prefix));
            });
            const discarded = todoList.items.length - retained.length;
            if (discarded === 0)
                return 0;
            todoList.items = retained;
            await save();
            return discarded;
        });
    }
    hasUnresolvedTodosSync(employeeId, sessionId) {
        const todoPath = this.getTodoPath(employeeId, sessionId);
        try {
            const data = this.persistence.readSync(todoPath);
            const parsed = JSON.parse(data);
            const items = Array.isArray(parsed?.items) ? parsed.items : [];
            return items.some(item => {
                if (!item || item.type !== 'todo') {
                    return false;
                }
                return (item.status === 'pending' || item.status === 'in_progress' || item.status === 'processing');
            });
        }
        catch (error) {
            if (error.code !== 'ENOENT') {
                console.warn('⚠️ [SessionTodo] Failed to synchronously load todo file:', error);
            }
            return false;
        }
    }
    /**
     * Add a queued message (legacy API for backwards compatibility)
     */
    async enqueue(employeeId, sessionId, content, metadata) {
        return this.addItem(employeeId, sessionId, content, 'message', metadata);
    }
    /**
     * Add a todo item
     */
    async addTodo(employeeId, sessionId, content, metadata) {
        return this.addItem(employeeId, sessionId, content, 'todo', metadata);
    }
    /**
     * Add multiple todo items at once
     */
    async addTodos(employeeId, sessionId, contents) {
        return this.mutateTodoList(employeeId, sessionId, async (todoList, save) => {
            const now = new Date().toISOString();
            const addedItems = [];
            for (const content of contents) {
                const trimmed = (0, conversation_history_cjs_1.stripPastedTags)(content).trim();
                if (!trimmed)
                    continue;
                const item = createTodoItem(this.uuid(), trimmed, todoList.nextOrder++, now);
                todoList.items.push(item);
                addedItems.push(item);
            }
            await save();
            return {
                addedItems,
                allItems: todoList.items.sort((a, b) => (a.order ?? 0) - (b.order ?? 0)),
            };
        });
    }
    /** Record an observational review and replace accepted proof without changing completion. */
    async recordCompletionProofReview(employeeId, sessionId, itemId, expectedCompletedAt, review, recoveredProof) {
        return this.mutateTodoList(employeeId, sessionId, async (todoList, save) => {
            const item = todoList.items.find(candidate => candidate.id === itemId);
            // A delayed reviewer must not overwrite a newer completion or reopen a changed item.
            if (!item ||
                item.type !== 'todo' ||
                item.status !== 'completed' ||
                item.completedAt !== expectedCompletedAt)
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
            if (recoveredProof)
                item.proof = recoveredProof;
            item.updatedAt = now;
            await save();
            return item;
        });
    }
    /** Reopen a resolved todo while preserving an auditable reason history. */
    async reopenTodo(employeeId, sessionId, itemId, reason, expectedCompletedAt) {
        const trimmedReason = (0, conversation_history_cjs_1.stripPastedTags)(reason).trim();
        if (!trimmedReason) {
            throw new Error('A reopen reason is required');
        }
        return this.mutateTodoList(employeeId, sessionId, async (todoList, save) => {
            const item = todoList.items.find(candidate => candidate.id === itemId);
            if (!item || item.type !== 'todo')
                return null;
            if (expectedCompletedAt &&
                (item.status !== 'completed' || item.completedAt !== expectedCompletedAt))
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
            await save();
            return item;
        });
    }
    /**
     * Add a single item (internal)
     */
    async addItem(employeeId, sessionId, content, type, metadata) {
        const trimmed = (0, conversation_history_cjs_1.stripPastedTags)(content).trim();
        if (!trimmed) {
            throw new Error('Content must be non-empty');
        }
        return this.mutateTodoList(employeeId, sessionId, async (todoList, save) => {
            const now = new Date().toISOString();
            const item = {
                ...createTodoItem(this.uuid(), trimmed, todoList.nextOrder++, now, type),
                ...(metadata ? { metadata } : {}),
            };
            todoList.items.push(item);
            await save();
            return {
                item,
                items: todoList.items.sort((a, b) => (a.order ?? 0) - (b.order ?? 0)),
            };
        });
    }
    /**
     * Claim next pending message for processing (legacy API)
     */
    async claimNextPending(employeeId, sessionId) {
        return this.mutateTodoList(employeeId, sessionId, async (todoList, save) => {
            // Only claim message-type items
            const index = todoList.items.findIndex(item => item.status === 'pending' && (item.type === 'message' || !item.type));
            if (index === -1) {
                return null;
            }
            const now = new Date().toISOString();
            todoList.items[index] = {
                ...todoList.items[index],
                status: 'processing',
                updatedAt: now,
            };
            await save();
            return todoList.items[index];
        });
    }
    /**
     * Mark a message item as pending again (legacy API)
     */
    async markPending(employeeId, sessionId, itemId) {
        await this.updateStatus(employeeId, sessionId, itemId, 'pending');
    }
    /**
     * Mark a message item as completed and remove it (legacy API for messages)
     */
    async markCompleted(employeeId, sessionId, itemId) {
        await this.mutateTodoList(employeeId, sessionId, async (todoList, save) => {
            const item = todoList.items.find(item => item.id === itemId);
            // For messages, remove them when completed (original behavior)
            if (item && (item.type === 'message' || !item.type)) {
                todoList.items = todoList.items.filter(item => item.id !== itemId);
                await save();
            }
        });
    }
    /**
     * Mark a todo as in progress
     */
    async markInProgress(employeeId, sessionId, itemId) {
        return this.updateStatus(employeeId, sessionId, itemId, 'in_progress');
    }
    /**
     * Mark a todo as completed with proof (tool execution reference)
     */
    async markTodoDone(employeeId, sessionId, itemId, proof, completionSummary, notes) {
        return this.mutateTodoList(employeeId, sessionId, async (todoList, save) => {
            const now = new Date().toISOString();
            const item = todoList.items.find(item => item.id === itemId);
            if (!item)
                return null;
            item.status = 'completed';
            item.updatedAt = now;
            item.completedAt = now;
            item.proof = proof;
            item.completionSummary = completionSummary.trim();
            if (notes) {
                item.metadata = { ...item.metadata, notes };
            }
            await save();
            return item;
        });
    }
    /**
     * Mark a todo as cancelled with reason and type
     * @deprecated Use markCancelled instead
     */
    async markNotPossible(employeeId, sessionId, itemId, reason, notes) {
        return this.markCancelled(employeeId, sessionId, itemId, 'not_possible', reason, notes);
    }
    /**
     * Mark a todo as cancelled with reason and type
     */
    async markCancelled(employeeId, sessionId, itemId, cancelledType, reason, notes) {
        return this.mutateTodoList(employeeId, sessionId, async (todoList, save) => {
            const now = new Date().toISOString();
            const item = todoList.items.find(item => item.id === itemId);
            if (!item || item.status === 'completed' || item.status === 'cancelled')
                return null;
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
            await save();
            return item;
        });
    }
    /**
     * Update item status
     */
    async updateStatus(employeeId, sessionId, itemId, status) {
        return this.mutateTodoList(employeeId, sessionId, async (todoList, save) => {
            const now = new Date().toISOString();
            const item = todoList.items.find(item => item.id === itemId);
            if (!item)
                return null;
            item.status = status;
            item.updatedAt = now;
            if (status === 'completed' || status === 'cancelled') {
                item.completedAt = now;
            }
            await save();
            return item;
        });
    }
    /**
     * Get a specific item by ID
     */
    async getItem(employeeId, sessionId, itemId) {
        const items = await this.list(employeeId, sessionId);
        return items.find(i => i.id === itemId) || null;
    }
    /**
     * Get summary of todo list status
     */
    async getSummary(employeeId, sessionId) {
        const items = await this.list(employeeId, sessionId);
        const pending = items.filter(i => i.status === 'pending');
        const inProgress = items.filter(i => i.status === 'in_progress');
        const processing = items.filter(i => i.status === 'processing');
        // Unresolved = pending, in_progress, or processing
        const unresolvedItems = [...pending, ...inProgress, ...processing];
        return {
            ...countTodoStatuses(items),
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
    async checkCanFinalize(employeeId, sessionId) {
        const summary = await this.getSummary(employeeId, sessionId);
        // Filter to only todo-type items for finalization check
        const items = await this.list(employeeId, sessionId);
        const todoItems = items.filter(i => i.type === 'todo');
        const unresolvedTodos = todoItems.filter(i => i.status === 'pending' || i.status === 'in_progress' || i.status === 'processing');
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
            unresolvedMessage: `The following todos must be completed or marked as not possible before finalizing:\n\n${unresolvedList}\n\n` +
                `Use p1_todo with action: "mark_done" to mark each todo as completed (with proof via tool execution) or provide a reason why it cannot be done.\n` +
                `Continue available work. Only after exhausting available paths and needing user help, call p1_system with action: "request_clarification" instead of completing the task.`,
        };
    }
}
exports.SessionTodoService = SessionTodoService;
