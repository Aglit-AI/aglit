const { createTodoItem, countTodoStatuses } = require('./session-todos.cjs');
Object.assign(exports, require('./delegation-notices.cjs'));
const { resolveCodexUserInput, codexUserInputHistory } = require('./codex-adapter.cjs');
/** Bounded transport replay. Cursors select data only; the host authorizes the session. */
class SessionEventStream {
  constructor(options = {}) {
    this.subscribers = options.subscribers ?? new Map();
    this.globalSubscribers = new Set();
    this.buffers = new Map(); this.captured = new WeakMap();
    this.epoch = options.epoch ?? Date.now().toString(36) + Math.random().toString(36).slice(2);
    this.sequence = 0; this.bytes = 0;
    this.maxBytes = options.maxBytes ?? 8 * 1024 * 1024;
    this.maxSessionBytes = options.maxSessionBytes ?? 1024 * 1024;
    this.maxSessions = options.maxSessions ?? 128;
  }
  capture(sessionId, event) {
    if (['live_stream_event', 'live_stream_snapshot'].includes(event.type)) {
      const { sessionCursor, ...liveFrame } = event;
      return liveFrame;
    }
    const previous = this.captured.get(event);
    if (previous?.sessionId === sessionId) return previous.event;
    const frame = { ...event, sessionCursor: this.epoch + ':' + (++this.sequence) };
    const json = JSON.stringify(frame), bytes = json.length * 3;
    const stored = JSON.parse(json);
    this.captured.set(event, { sessionId, event: stored });
    this.captured.set(stored, { sessionId, event: stored });
    let buffer = this.buffers.get(sessionId);
    if (!buffer) { buffer = { frames: [], bytes: 0, evicted: false }; this.buffers.set(sessionId, buffer); }
    this.buffers.delete(sessionId); this.buffers.set(sessionId, buffer);
    buffer.frames.push({ event: stored, bytes }); buffer.bytes += bytes; this.bytes += bytes;
    while (buffer.frames.length > 512 || buffer.bytes > this.maxSessionBytes) {
      const removed = buffer.frames.shift(); buffer.bytes -= removed.bytes; this.bytes -= removed.bytes; buffer.evicted = true;
    }
    while (this.buffers.size > this.maxSessions || this.bytes > this.maxBytes) {
      const id = this.buffers.keys().next().value;
      this.bytes -= this.buffers.get(id).bytes; this.buffers.delete(id);
    }
    return stored;
  }
  publish(sessionId, event) {
    const frame = this.capture(sessionId, event);
    let delivered = false;
    for (const listener of [...(this.subscribers.get(sessionId) ?? []), ...this.globalSubscribers]) {
      try { listener(frame); delivered = true; }
      catch { this.subscribers.get(sessionId)?.delete(listener); this.globalSubscribers.delete(listener); }
    }
    return delivered;
  }
  replay(sessionId, cursor) {
    const buffer = this.buffers.get(sessionId);
    if (!cursor) {
      const frames = buffer?.frames ?? [];
      const started = frames.findLastIndex(frame => frame.event.type === 'message_start');
      const terminal = frames.findLastIndex(frame => ['session_finalized', 'session_stop'].includes(frame.event.type));
      const start = Math.max(started, terminal + 1);
      const resetRequired = Boolean(buffer?.evicted && started < 0 && terminal < 0);
      return { events: resetRequired ? [] : frames.slice(start).map(frame => frame.event), resetRequired };
    }
    const index = buffer?.frames.findIndex(frame => frame.event.sessionCursor === cursor) ?? -1;
    return index >= 0 ? { events: buffer.frames.slice(index + 1).map(frame => frame.event), resetRequired: false }
      : { events: [], resetRequired: true };
  }
  subscribe(sessionId, listener, cursor, liveKey = sessionId) {
    let set = this.subscribers.get(liveKey);
    if (!set) { set = new Set(); this.subscribers.set(liveKey, set); }
    // Install before replay. Reentrant publications queue behind the captured snapshot.
    let replaying = true; const queued = [];
    const receive = event => replaying ? queued.push(event) : listener(event);
    set.add(receive);
    const unsubscribe = () => { set.delete(receive); if (!set.size) this.subscribers.delete(liveKey); };
    const replay = this.replay(sessionId, cursor);
    try {
      const delivered = new Set();
      for (const event of replay.events) { listener(event); delivered.add(event.sessionCursor); }
      for (const event of queued) if (!delivered.has(event.sessionCursor)) { listener(event); delivered.add(event.sessionCursor); }
      replaying = false;
    } catch (error) { unsubscribe(); throw error; }
    return { unsubscribe, resetRequired: replay.resetRequired };
  }
  subscribeAll(listener) { this.globalSubscribers.add(listener); return () => this.globalSubscribers.delete(listener); }
}
exports.SessionEventStream = SessionEventStream;

"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.NativeSessionStore = void 0;
function clone(value) { return JSON.parse(JSON.stringify(value)); }
function restore(conversation) {
    const result = clone(conversation);
    result.startTime = new Date(result.startTime);
    result.lastActivity = new Date(result.lastActivity);
    result.messages.forEach(message => { message.timestamp = new Date(message.timestamp); });
    result.toolExecutions.forEach(tool => {
        tool.timestamp = new Date(tool.timestamp);
        // Older mobile histories stored intent as an action label, which the shared
        // preview correctly renders as status even when reason text is hidden.
        if (tool.toolName === 'mini_computer.local_tool' && typeof tool.arguments?.action === 'string' && tool.presentation) {
            tool.presentation.actionLabel = tool.arguments.action.replace(/_/g, ' ');
        }
    });
    return result;
}
/** Native app capability. A caller-supplied agent or session ID never expands this store's scope. */
class NativeSessionStore {
    employeeId;
    deviceId;
    state;
    persistence;
    runner;
    uuid;
    createTiming;
    approvalTimeoutMs;
    sessions = new Map();
    active = new Map();
    textTurns = new Map();
    eventStream = new SessionEventStream();
    writes = Promise.resolve();
    approvals = new Map();
    constructor(employeeId, deviceId, state, persistence, runner, uuid, createTiming, approvalTimeoutMs) {
        this.employeeId = employeeId;
        this.deviceId = deviceId;
        this.state = state;
        this.persistence = persistence;
        this.runner = runner;
        this.uuid = uuid;
        this.createTiming = createTiming;
        this.approvalTimeoutMs = approvalTimeoutMs;
    }
    static mergeTool(previous, next) {
        if (!previous) return next;
        const merged = { ...previous, ...next,
            timestamp: new Date(Math.min(new Date(previous.timestamp).getTime(), new Date(next.timestamp).getTime())),
            presentation: { ...previous.presentation, ...Object.fromEntries(Object.entries(next.presentation ?? {}).filter(([, value]) => value != null)) },
            metadata: { ...previous.metadata, ...next.metadata },
        };
        if (next.metadata?.isExecuting === false && next.metadata?.approvalStatus !== 'pending') {
            delete merged.metadata.pendingApproval;
            delete merged.metadata.isPendingApproval;
            if (['pending', 'pending_approval', 'executing'].includes(merged.metadata.status))
                merged.metadata.status = next.isError ? 'error' : 'completed';
        }
        return merged;
    }
    static toolFromEntry(entry, options = {}) {
        const normalize = options.normalizeMetadata ?? (value => value);
        const result = entry.content ?? '';
        const responseMeta = result && typeof result === 'object' ? result._meta : undefined;
        const metadata = normalize({ ...entry.metadata,
            ...(result && typeof result === 'object' ? result.metadata : undefined) });
        const toolName = entry.tool_name ?? entry.toolName ?? 'unknown';
        const approvalStatus = metadata.approvalStatus;
        const pending = entry.content === 'PENDING_APPROVAL' || approvalStatus === 'pending';
        const executing = entry.content === 'PENDING_EXECUTION' || metadata.isExecuting === true;
        const failed = entry.is_error === true || entry.isError === true;
        const presentation = options.presentation?.(toolName, metadata, responseMeta) ?? metadata.presentation ?? {
            resolvedToolId: metadata.resolvedToolId ?? toolName,
            displayName: metadata.displayName ?? toolName,
            ...(metadata.actionLabel ? { actionLabel: metadata.actionLabel } : {}),
            ...(metadata.appIcon ? { appIcon: metadata.appIcon } : {}),
            ...(metadata.appId ? { appId: metadata.appId } : {}),
        };
        const tool = { id: entry.tool_use_id ?? entry.toolUseId,
            toolName, presentation, arguments: entry.arguments ?? {}, result,
            isError: failed, timestamp: new Date(entry.timestamp), filePath: options.sessionPath ?? '',
            metadata, provider: String(metadata.provider ?? 'codex').toLowerCase(),
            toolExecutionContext: { status: pending ? 'pending' : executing ? 'executing' : failed ? 'error' : 'completed' },
            approvalStatus, requiresApproval: pending || metadata.requiresApproval === true || metadata.approvalRequired === true,
            ...(responseMeta ? { _meta: responseMeta } : {}),
        };
        if (options.includeFullToolData && result && typeof result === 'object' && !Array.isArray(result)) {
            tool.fullToolData = { request: { toolName, arguments: tool.arguments }, response: result,
                isError: failed, timestamp: entry.timestamp, metadata };
        }
        return tool;
    }
    static async open(options) {
        const store = new NativeSessionStore(options.employeeId, options.deviceId, options.state, options.persistence, options.runner, options.uuid, options.timing ?? (() => ({ mark() { } })), options.approvalTimeoutMs ?? 600000);
        // Who types into this store's composer. Without it the shared timeline labels the
        // user's own messages "Unknown sender".
        store.userAuthor = options.userAuthor;
        const saved = await options.persistence.load();
        let recoveredInterruption = false;
        if (saved != null) {
            const snapshot = saved;
            if (snapshot.version !== 1 || !Array.isArray(snapshot.sessions) || snapshot.sessions.length > 100)
                throw new Error('Invalid saved sessions');
            for (const entry of snapshot.sessions) {
                const conversation = entry?.conversation;
                if (!conversation || Object.hasOwn(conversation, 'agentId') || typeof conversation.id !== 'string' || conversation.employeeId !== options.employeeId ||
                    conversation.sessionContext?.deviceId !== options.deviceId || !Array.isArray(conversation.messages) || !Array.isArray(conversation.toolExecutions) ||
                    (entry.threadId !== undefined && typeof entry.threadId !== 'string') || store.sessions.has(conversation.id)) {
                    throw new Error('Saved session scope is invalid');
                }
                if (entry.todos !== undefined && (!Array.isArray(entry.todos) || entry.todos.length > 500 ||
                    new Set(entry.todos.map(item => item?.id)).size !== entry.todos.length ||
                    entry.todos.some(item => !item || typeof item.id !== 'string' || !item.id || typeof item.content !== 'string' || !item.content.trim() || item.content.length > 4000 || !['pending', 'in_progress', 'completed', 'cancelled'].includes(item.status) || typeof item.createdAt !== 'string' || typeof item.updatedAt !== 'string')))
                    throw new Error('Invalid saved todos');
                // A stored question is a UI projection; a restarted process has no original RPC waiter.
                if (conversation.pausedAction?.userInputRequest) conversation.pausedAction = null;
                if (Array.isArray(conversation.pendingApprovals))
                    conversation.pendingApprovals = conversation.pendingApprovals.filter(item => !item.userInputRequest);
                if (entry.interrupted === true && !conversation.messages.at(-1)?.metadata?.executionInterrupted) {
                    // A new process has no original runner. Preserve its receipts,
                    // explain the interrupted state once, and never replay input.
                    conversation.messages.push({ id: store.uuid(), role: 'assistant',
                        content: 'Computer work stopped before completion. Saved files and messages are preserved. Review the last tool result, then ask to continue; previously submitted actions are not automatically repeated.',
                        timestamp: new Date(), sessionId: conversation.id, messageType: 'message', finalized: true,
                        metadata: { executionInterrupted: true },
                    });
                    recoveredInterruption = true;
                }
                store.sessions.set(conversation.id, { ...entry, conversation: restore(conversation) });
            }
        }
        if (recoveredInterruption) await store.mutate(() => {});
        return store;
    }
    publishLiveStream(sessionId, stream) {
        this.emit(sessionId, 'live_stream_event', { employeeId: this.employeeId, event: stream });
    }
    subscribe(listener) { return this.eventStream.subscribeAll(listener); }
    emit(sessionId, type, payload = {}) {
        const event = { ...payload, type, sessionId, timestamp: new Date().toISOString() };
        this.eventStream.publish(sessionId, event);
    }
    entry(sessionId) {
        const entry = this.sessions.get(sessionId);
        if (!entry)
            throw new Error('Unknown session');
        return entry;
    }
    mutate(operation) {
        const pending = this.writes.then(async () => {
            const before = clone([...this.sessions.entries()]);
            try {
                const result = operation();
                const snapshot = { version: 1, sessions: clone([...this.sessions.values()]) };
                await this.persistence.save(snapshot);
                return result;
            }
            catch (error) {
                this.sessions = new Map(before.map(([id, entry]) => [id, { ...entry, conversation: restore(entry.conversation) }]));
                throw error;
            }
        });
        this.writes = pending.catch(() => { });
        return pending;
    }
    async create(options = {}) {
        if (!options || typeof options !== 'object' || Array.isArray(options) || Object.keys(options).some(key => key !== 'workingDirectory') ||
            options.workingDirectory !== undefined && (typeof options.workingDirectory !== 'string' || !options.workingDirectory.startsWith('/') || options.workingDirectory.length > 4096 || /[\x00-\x1f]/.test(options.workingDirectory)))
            throw new Error('Invalid native project directory');
        return this.mutate(() => {
            if (this.sessions.size >= 100)
                throw new Error('Chat limit reached');
            const id = this.uuid(), now = new Date(), state = this.state();
            if (this.sessions.has(id))
                throw new Error('Duplicate session identifier');
            const conversation = {
                id, employeeId: this.employeeId, agentName: state.assistant_name, sessionPath: '',
                startTime: now, lastActivity: now, title: 'New chat', messages: [], toolExecutions: [],
                sessionContext: { deviceId: this.deviceId, channel: 'local',
                    ...(options.workingDirectory ? { workingDirectory: options.workingDirectory, project: options.workingDirectory } : {}),
                    providerSettings: { chatProvider: 'codex', chatModel: state.model } },
            };
            this.sessions.set(id, { conversation });
            return restore(conversation);
        });
    }
    async runLocalTool(input, signal, execute, onPending) {
        if (signal.aborted || this.closed) throw new Error('Computer action cancelled');
        if (this.localToolRunning) throw new Error('Wait for the current computer action to finish');
        this.localToolRunning = true;
        try {
            const snapshot = clone(input);
            let conversation = [...this.sessions.values()].map(entry => entry.conversation)
                .find(item => item.sessionContext?.localComputerActions === true);
            if (!conversation) {
                const created = await this.create();
                await this.mutate(() => {
                    const item = this.entry(created.id).conversation;
                    item.title = 'Computer actions'; item.sessionContext.localComputerActions = true;
                });
                conversation = this.entry(created.id).conversation;
            }
            if (signal.aborted || this.closed) throw new Error('Computer action cancelled');
            const sessionId = conversation.id, id = this.uuid();
            const tool = { id, toolName: 'mini_computer.local_tool', arguments: snapshot,
                result: null, isError: false, timestamp: new Date(), filePath: '',
                presentation: { resolvedToolId: 'mini_computer.local_tool',
                    displayName: snapshot.action === 'terminal_execute' ? 'Terminal' : 'Computer' },
                metadata: { status: 'executing', isExecuting: true } };
            await this.publish(sessionId, { type: 'tool_start', tool });
            try {
                if (signal.aborted || this.closed) throw new Error('Computer action cancelled');
                const result = await execute(snapshot, (approved, approvalSignal) =>
                    this.requestToolApproval(sessionId, id, approved, approvalSignal, () => onPending(sessionId, id)));
                await this.publish(sessionId, { type: 'tool_complete', tool: { ...tool, result,
                    metadata: { ...tool.metadata, status: 'completed', isExecuting: false } } });
                return result;
            } catch (error) {
                await this.publish(sessionId, { type: 'tool_error', tool: { ...tool, isError: true,
                    result: { error: error instanceof Error ? error.message : 'Computer action failed' },
                    metadata: { ...tool.metadata, status: 'error', isExecuting: false } } });
                throw error;
            }
        } finally { this.localToolRunning = false; }
    }
    async requestToolApproval(sessionId, id, input, signal, onPending) {
        if (signal.aborted || this.approvals.has(id))
            return false;
        const conversation = this.entry(sessionId).conversation;
        const tool = conversation.toolExecutions.find(record => record.id === id);
        if (!tool || JSON.stringify(tool.arguments) !== JSON.stringify(input))
            throw new Error('Approval does not match the pending tool');
        let decide;
        const decision = new Promise(resolve => { decide = resolve; });
        this.approvals.set(id, { sessionId, decide });
        const reject = () => decide(false);
        signal.addEventListener('abort', reject, { once: true });
        const timeout = setTimeout(reject, this.approvalTimeoutMs);
        try {
            await this.mutate(() => {
                tool.metadata = { ...tool.metadata, status: 'pending_approval', isExecuting: false };
                conversation.pausedAction = { id, type: 'tool', status: 'pending', createdAt: new Date(), employeeId: this.employeeId, sessionId,
                    message: typeof tool.metadata?.toolReason === 'string' ? tool.metadata.toolReason : undefined,
                    tool: { name: tool.toolName, presentation: tool.presentation, arguments: clone(tool.arguments), metadata: clone(tool.metadata ?? {}) } };
                conversation.pendingApprovals = [conversation.pausedAction];
            });
            this.emit(sessionId, 'tool_start', { data: clone(tool) });
            this.emit(sessionId, 'active_chats_changed');
            if (!signal.aborted) onPending?.();
            if (signal.aborted)
                reject();
            const approved = await decision;
            return approved && !signal.aborted;
        }
        finally {
            clearTimeout(timeout);
            signal.removeEventListener('abort', reject);
            this.approvals.delete(id);
            await this.mutate(() => {
                conversation.pausedAction = null;
                conversation.pendingApprovals = [];
                tool.metadata = { ...tool.metadata, status: 'executing', isExecuting: true };
            });
            this.emit(sessionId, 'tool_start', { data: clone(tool) });
            this.emit(sessionId, 'active_chats_changed');
        }
    }
    async requestUserInput(sessionId, request, signal) {
        const entry = this.entry(sessionId);
        return resolveCodexUserInput(request, {
            threadId: entry.threadId, turnId: request.turnId, signal,
            request: async question => {
                const id = question.itemId, conversation = entry.conversation;
                if (this.approvals.has(id) || conversation.pausedAction?.status === 'pending')
                    throw new Error('Another action is already awaiting input');
                let decide;
                const decision = new Promise(resolve => { decide = resolve; });
                this.approvals.set(id, { sessionId, kind: 'user-input', request: question, signal, decide });
                const abort = () => decide(null);
                signal.addEventListener('abort', abort, { once: true });
                try {
                    await this.mutate(() => {
                        const history = codexUserInputHistory(question);
                        if (!conversation.messages.some(message => message.metadata?.messageId === history.metadata.messageId))
                            conversation.messages.push({ ...history, id: history.metadata.messageId,
                                timestamp: new Date(), sessionId, messageType: 'message', finalized: true });
                        conversation.pausedAction = { id, type: 'manual', status: 'pending', createdAt: new Date(),
                            employeeId: this.employeeId, sessionId, userInputRequest: clone(question),
                            message: question.questions.map(item => item.question).join('\n') };
                        conversation.pendingApprovals = [conversation.pausedAction];
                    });
                    this.emit(sessionId, 'history_refresh');
                    this.emit(sessionId, 'active_chats_changed');
                    if (signal.aborted) abort();
                    const response = await decision;
                    if (!response || signal.aborted) throw new Error('User input cancelled');
                    await this.mutate(() => {
                        const history = codexUserInputHistory(question, response.answers);
                        if (!conversation.messages.some(message => message.metadata?.messageId === history.metadata.messageId))
                            conversation.messages.push({ ...history, id: history.metadata.messageId,
                                timestamp: new Date(), sessionId, messageType: 'message', finalized: true });
                    });
                    return response;
                } finally {
                    signal.removeEventListener('abort', abort);
                    this.approvals.delete(id);
                    await this.mutate(() => {
                        if (conversation.pausedAction?.id === id) conversation.pausedAction = null;
                        conversation.pendingApprovals = (conversation.pendingApprovals ?? []).filter(item => item.id !== id);
                    });
                    this.emit(sessionId, 'history_refresh');
                    this.emit(sessionId, 'active_chats_changed');
                }
            },
        });
    }
    async decideUserInput(sessionId, id, answers) {
        this.entry(sessionId);
        const pending = this.approvals.get(id);
        if (!pending || pending.sessionId !== sessionId || pending.kind !== 'user-input')
            throw new Error('No pending user input request in this chat');
        if (answers === null) { this.approvals.delete(id); pending.decide(null); return; }
        const result = await resolveCodexUserInput(pending.request, {
            threadId: pending.request.threadId, turnId: pending.request.turnId, signal: pending.signal,
            request: async () => ({ answers }),
        });
        if (this.approvals.get(id) !== pending) throw new Error('User input request is no longer active');
        this.approvals.delete(id);
        pending.decide(result);
    }
    decideToolApproval(sessionId, id, approved) {
        this.entry(sessionId);
        const pending = this.approvals.get(id);
        if (!pending || pending.sessionId !== sessionId || pending.kind === 'user-input')
            throw new Error('No pending approval in this chat');
        this.approvals.delete(id);
        pending.decide(approved);
    }
    isBusy() { return this.active.size > 0; }
    async setChatTitle(sessionId, title) {
        if (typeof title !== 'string' || !title.trim() || title.trim().length > 100)
            throw new Error('Enter a chat title of at most 100 characters');
        const normalizedTitle = title.trim();
        await this.mutate(() => {
            const conversation = this.entry(sessionId).conversation;
            // A linked task owns its title; ordinary chat initialization cannot rename it.
            if (conversation.taskId)
                return;
            conversation.title = normalizedTitle;
            conversation.sessionContext.titleSource = 'explicit';
        });
        const persistedTitle = this.entry(sessionId).conversation.title;
        this.emit(sessionId, 'session_title_updated', { title: persistedTitle });
        return { action: 'set_chat_title', success: true, title: persistedTitle };
    }
    async todo(sessionId, input) {
        this.entry(sessionId);
        if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Todo input required');
        const fields = { add: ['action', 'items'], view: ['action', 'statusFilter'], mark_done: ['action', 'todoId', 'proof', 'completionSummary', 'cancelledType', 'cancelledReason', 'notes', 'windowId'] };
        if (!fields[input.action] || Object.keys(input).some(key => !fields[input.action].includes(key))) throw new Error('Invalid todo input');
        const snapshot = () => {
            const all = this.entry(sessionId).todos ?? [];
            const filter = input.statusFilter;
            const items = all.filter(item => !filter || (filter === 'unresolved' ? ['pending', 'in_progress'].includes(item.status) : filter === 'resolved' ? ['completed', 'cancelled'].includes(item.status) : filter === 'not_possible' ? item.cancelledType === filter : item.status === filter));
            const { processing: _processing, ...summary } = countTodoStatuses(all);
            return { action: input.action, success: true, items: clone(items), summary };
        };
        if (input.action === 'view') {
            if (input.statusFilter !== undefined && !['pending', 'in_progress', 'completed', 'not_possible', 'unresolved', 'resolved'].includes(input.statusFilter)) throw new Error('Invalid todo filter');
            await this.writes;
            return snapshot();
        }
        const result = await this.mutate(() => {
            const entry = this.entry(sessionId), now = new Date().toISOString();
            entry.todos ??= [];
            if (input.action === 'add') {
                if (!Array.isArray(input.items) || !input.items.length || input.items.length > 100 || input.items.some(item => typeof item !== 'string' || !item.trim() || item.length > 4000) || entry.todos.length + input.items.length > 500) throw new Error('Invalid todo items');
                const offset = entry.todos.length;
                entry.todos.push(...input.items.map((content, index) => createTodoItem(this.uuid(), content.trim(), offset + index, now)));
                const { summary } = snapshot();
                return { action: 'add', success: true, addedCount: input.items.length, addedItems: entry.todos.slice(offset).map(item => ({ id: item.id, content: item.content, completionGuidance: 'Verify the outcome, then mark_done with completionSummary and proof.toolExecutionId from a successful source tool in this chat.' })), summary };
            } else {
                const item = entry.todos.find(item => item.id === input.todoId);
                if (!item) throw new Error('Unknown todo in this chat');
                if (item.status !== 'pending' && item.status !== 'in_progress') throw new Error('Todo is already resolved');
                if ((input.notes !== undefined && typeof input.notes !== 'string') || (input.windowId !== undefined && typeof input.windowId !== 'string')) throw new Error('Invalid todo metadata');
                const cancelled = input.cancelledType !== undefined || input.cancelledReason !== undefined;
                if (cancelled) {
                    if (!['not_possible', 'no_longer_needed', 'error', 'other'].includes(input.cancelledType) || typeof input.cancelledReason !== 'string' || !input.cancelledReason.trim() || input.proof !== undefined || input.completionSummary !== undefined) throw new Error('Cancellation requires a type and reason only');
                    Object.assign(item, { status: 'cancelled', cancelledType: input.cancelledType, cancelledReason: input.cancelledReason.trim() });
                } else {
                    if (typeof input.completionSummary !== 'string' || !input.completionSummary.trim()) throw new Error('Completion summary required');
                    const proof = input.proof;
                    // Native tools have audited results but no desktop asset/notification renderer.
                    // Accept only an earlier successful source execution from this exact chat.
                    if (!proof || typeof proof !== 'object' || Object.keys(proof).some(key => !['toolExecutionId', 'caption'].includes(key)) || typeof proof.toolExecutionId !== 'string' || (proof.caption !== undefined && typeof proof.caption !== 'string')) throw new Error('Use proof.toolExecutionId from an earlier successful source tool in this chat');
                    const source = entry.conversation.toolExecutions.find(tool => tool.id === proof.toolExecutionId && !['p1_todo', 'p1_task', 'p1_system'].includes(tool.toolName) && !tool.isError && tool.metadata?.isExecuting === false);
                    if (!source) throw new Error('Successful source tool evidence required');
                    const receipt = source.result;
                    if (receipt?.success === false || receipt?.isError === true || receipt?.error || (typeof receipt?.exitCode === 'number' && receipt.exitCode !== 0)) throw new Error('Failed source tool cannot prove completion');
                    Object.assign(item, { status: 'completed', completionSummary: input.completionSummary.trim(), completedAt: now, proof: { ...clone(proof), id: source.id, toolName: source.toolName, displayName: source.presentation?.displayName, timestamp: new Date(source.timestamp).getTime(), success: true, description: proof.caption } });
                }
                item.updatedAt = now;
                return { action: 'mark_done', success: true, todoId: item.id, content: item.content, status: item.status, ...(item.status === 'completed' ? { completionSummary: item.completionSummary, proof: clone(item.proof) } : { cancelledType: item.cancelledType, cancelledReason: item.cancelledReason }) };
            }
        });
        this.emit(sessionId, 'history_refresh');
        return result;
    }
    async bindTask(sessionId, task) {
        await this.mutate(() => {
            const conversation = this.entry(sessionId).conversation;
            if (conversation.taskId && conversation.taskId !== task.id)
                throw new Error('Chat already belongs to another task');
            conversation.taskId = task.id;
            conversation.title = task.name;
            Object.assign(conversation.sessionContext, { taskId: task.id, taskName: task.name, ticketId: task.ticketId, titleSource: 'task' });
        });
    }
    userAuthorMetadata() {
        const author = this.userAuthor?.();
        return author && author.kind === 'user' && typeof author.id === 'string' && author.id && typeof author.displayName === 'string' && author.displayName
            ? { author: { kind: 'user', id: author.id, displayName: author.displayName, ...(typeof author.email === 'string' && author.email ? { email: author.email } : {}) } }
            : {};
    }
    conversation(sessionId) { return restore(this.entry(sessionId).conversation); }
    getChatTitle(sessionId) { return this.entry(sessionId).conversation.title; }
    chatProviderSettings(sessionId) { return clone(this.entry(sessionId).conversation.sessionContext.providerSettings ?? {}); }
    async setChatProviderSettings(sessionId, settings, assertCurrent) {
        await this.mutate(() => {
            assertCurrent?.();
            const entry = this.entry(sessionId), context = entry.conversation.sessionContext;
            if (this.active.has(sessionId) || this.voiceRunners.has(sessionId) || this.textTurns.has(sessionId) ||
                entry.conversation.messages.some(message => message.metadata?.nativeDelivery === 'pending'))
                throw new Error('Finish the current chat turn before changing models.');
            const previous = context.providerSettings;
            if (previous?.chatProvider !== settings.chatProvider || previous?.chatEndpointId !== settings.chatEndpointId ||
                previous?.useModelProxy !== settings.useModelProxy) {
                delete entry.threadId;
                this.preparedVoiceRunners.delete(sessionId);
            } else if (previous?.chatModel !== settings.chatModel || previous?.reasoningEffort !== settings.reasoningEffort) {
                this.preparedVoiceRunners.delete(sessionId);
            }
            context.providerSettings = clone(settings);
        });
    }
    async setVoiceMode(sessionId, voiceMode) {
        if (typeof voiceMode !== 'boolean') throw new Error('Invalid voice mode');
        await this.mutate(() => { this.entry(sessionId).conversation.sessionContext.voiceMode = voiceMode; });
    }
    voiceRunners = new Map();
    // Speech/error cards in the app do not establish a native disk rollout.
    // Retain the original runner across End/retry until a text turn replaces it.
    preparedVoiceRunners = new Map();
    nativeThreadId(sessionId) {
        const id = this.entry(sessionId).threadId;
        if (typeof id !== 'string' || !id) throw new Error('Send a message in this chat before starting voice.');
        return id;
    }
    async prepareNativeVoiceThread(sessionId) {
        this.entry(sessionId);
        if (!this.state().provider_connected) throw new Error('Connect your ChatGPT account first');
        if (this.active.size) throw new Error('Wait for the running chat to finish');
        const controller = new AbortController();
        let runner;
        this.active.set(sessionId, controller);
        try {
            const entry = this.entry(sessionId);
            // The store's existing 100-chat limit also bounds these retained owners.
            let prepared = this.preparedVoiceRunners.get(sessionId);
            if (!prepared) {
                prepared = { publish: event => this.publish(sessionId, event) };
                prepared.runner = this.runner({ sessionId, workingDirectory: entry.conversation.sessionContext?.workingDirectory, threadId: entry.threadId, taskId: entry.conversation.taskId },
                    event => prepared.publish(event));
                // Retain it before preparation yields: cancellation can arrive
                // after native thread creation but before its receipt returns.
                this.preparedVoiceRunners.set(sessionId, prepared);
            }
            runner = prepared.runner;
            if (!runner.prepareVoice) throw new Error('This installation needs an update to connect chat voice.');
            const id = await runner.prepareVoice(controller.signal);
            if (controller.signal.aborted || id !== this.nativeThreadId(sessionId)) throw new Error('Voice start was cancelled.');
            this.preparedVoiceRunners.set(sessionId, prepared);
            this.voiceRunners.set(sessionId, { runner, threadId: id, turns: new Set() });
            return id;
        } catch (error) { runner?.releaseVoice?.(); throw error; }
        finally { if (this.active.get(sessionId) === controller) this.active.delete(sessionId); }
    }
    async observeNativeVoiceTurn(sessionId, threadId, turnId) {
        const owner = this.voiceRunners.get(sessionId);
        if (!owner || owner.threadId !== threadId || threadId !== this.nativeThreadId(sessionId) ||
            typeof turnId !== 'string' || !turnId || !owner.runner.observeVoiceTurn)
            throw new Error('Original native voice owner required');
        if (owner.turns.has(turnId)) return;
        owner.turns.add(turnId);
        if (owner.turns.size > 256) owner.turns.delete(owner.turns.values().next().value);
        const operation = (owner.tail ?? Promise.resolve()).then(() => this.observeQueuedVoiceTurn(sessionId, owner, turnId));
        owner.tail = operation;
        return operation;
    }
    async publishNativeVoiceTranscript(sessionId, threadId, transcript) {
        const owner = this.voiceRunners.get(sessionId);
        if (!owner || owner.threadId !== threadId || threadId !== this.nativeThreadId(sessionId))
            throw new Error('Original native voice owner required');
        const conversation = this.entry(sessionId).conversation;
        const index = conversation.messages.findIndex(message => message.id === transcript.id);
        const message = require('./codex-voice.cjs').codexVoiceMessage(threadId, transcript,
            index < 0 ? new Date() : conversation.messages[index].timestamp);
        if (transcript.finalized === false) {
            // Live speech updates the existing card; durable history commits at completion.
            if (index < 0) conversation.messages.push(message); else conversation.messages[index] = message;
            this.emit(sessionId, 'message_added', { message: clone(message), data: clone(message) });
            return;
        }
        try {
            await this.publish(sessionId, { type: 'message_added', message });
        } finally {
            if (transcript.source === 'native_voice_error') this.emit(sessionId, 'provider_error', {
                source: 'native_voice_error', nativeVoiceCallId: transcript.realtimeSessionId, message: transcript.text,
            });
        }
    }
    async observeQueuedVoiceTurn(sessionId, owner, turnId) {
        if (this.voiceRunners.get(sessionId) !== owner) return;
        if (this.active.size) throw new Error('Another native turn is already running');
        const controller = new AbortController(); owner.controller = controller;
        this.active.set(sessionId, controller);
        try {
            const receipt = this.mutate(() => { this.entry(sessionId).interrupted = true; });
            const observed = owner.runner.observeVoiceTurn(turnId, controller.signal);
            void observed.catch(() => {});
            await receipt;
            this.emit(sessionId, 'active_chats_changed');
            this.emit(sessionId, 'message_stream_start');
            await observed;
            if (controller.signal.aborted || this.voiceRunners.get(sessionId) !== owner) return;
            await this.mutate(() => { this.entry(sessionId).interrupted = false; });
            this.emit(sessionId, 'message_stream_end'); this.emit(sessionId, 'session_finalized');
        } finally {
            if (this.active.get(sessionId) === controller) this.active.delete(sessionId);
            if (owner.controller === controller) owner.controller = undefined;
            this.emit(sessionId, 'active_chats_changed');
        }
    }
    releaseNativeVoiceThread(sessionId) {
        const owner = this.voiceRunners.get(sessionId);
        if (owner) {
            this.voiceRunners.delete(sessionId); owner.controller?.abort(); owner.runner.releaseVoice?.();
        }
    }
    attention(sessionId) {
        const conversation = this.entry(sessionId).conversation;
        const action = conversation.pausedAction;
        const pending = action?.status === 'pending' ? this.approvals.get(action.id) : undefined;
        const live = pending?.sessionId === sessionId && !pending.signal?.aborted;
        return {
            awaitingUserMessage: Boolean(live && pending.kind === 'user-input'),
            hasPendingApproval: Boolean(live && pending.kind !== 'user-input'),
            pausedAction: live ? clone(action) : null,
        };
    }
    summaries() {
        return [...this.sessions.values()].filter(({ conversation }) => conversation.messages.length ||
            conversation.toolExecutions.length || conversation.taskId || this.active.has(conversation.id))
          .map(({ conversation, interrupted }) => ({
            id: conversation.id, sessionId: conversation.id, employeeId: this.employeeId, agentName: conversation.agentName,
            title: conversation.title, lastActivity: conversation.lastActivity, createdAt: conversation.startTime,
            updatedAt: conversation.lastActivity, messageCount: conversation.messages.length, toolExecutionCount: conversation.toolExecutions.length,
            hasErrors: Boolean(conversation.sessionContext.hasError), status: this.active.has(conversation.id) ? 'active' : 'completed',
            executionStatus: this.active.has(conversation.id) ? 'running' : interrupted ? 'interrupted' : 'completed',
            ...this.attention(conversation.id),
            sessionContext: { ...conversation.sessionContext, awaitingUserMessage: this.attention(conversation.id).awaitingUserMessage },
        })).sort((a, b) => new Date(b.lastActivity).getTime() - new Date(a.lastActivity).getTime());
    }
    activeSummaries() {
        return this.summaries().filter(summary => this.active.has(summary.id)).map(summary => ({
            streamId: `mobile:${summary.id}`, sessionId: summary.id, employeeId: this.employeeId, agentName: summary.agentName,
            title: summary.title, startTime: new Date(summary.createdAt).getTime(), lastActivity: new Date(summary.lastActivity).getTime(),
            status: 'active', executionStatus: 'running', hasErrors: summary.hasErrors, provider: 'codex',
            awaitingUserMessage: summary.awaitingUserMessage, hasPendingApproval: summary.hasPendingApproval,
            pausedAction: summary.pausedAction,
        }));
    }
    isActive(sessionId) { return this.active.has(sessionId); }
    hasAcceptedMessage(sessionId, clientMessageId, text, attachments) {
        const existing = this.entry(sessionId).conversation.messages.find(message => message.role === 'user' && message.clientMessageId === clientMessageId);
        if (existing && (existing.content !== text || JSON.stringify(existing.attachments ?? []) !== JSON.stringify(attachments ?? [])))
            throw new Error('Client message identifier already has different content');
        return Boolean(existing);
    }
    // Native host capability only: never mounted as an HTTP/tool action. Delivery is
    // durable and idempotent in the original conversation, including after restart.
    // The host calls this only after the original target authenticates the exact task.
    // Refresh presentation metadata, preserving audited tool arguments and result bytes.
    async receiveDelegationTicket(sessionId, binding) {
        if (!/^[A-Z][A-Z0-9]*-[1-9][0-9]*$/.test(binding.ticketId || '')) return;
        const changed = [];
        await this.mutate(() => {
            for (const tool of this.entry(sessionId).conversation.toolExecutions) {
                const saved = tool.metadata?.nativeDelegation;
                if (saved?.deviceId !== binding.deviceId || saved.taskId !== binding.taskId || saved.ticketId === binding.ticketId) continue;
                const employeeName = typeof binding.employeeName === 'string' && binding.employeeName.trim() ? binding.employeeName : saved.employeeName;
                tool.metadata = {...tool.metadata,nativeDelegation:{...saved,ticketId:binding.ticketId,employeeName},
                    ...(tool.metadata.taskMessage ? {taskMessage:{...tool.metadata.taskMessage,destinationLabel:`${employeeName} (${binding.ticketId})`}}:{})};
                changed.push(clone(tool));
            }
        });
        for (const tool of changed) this.emit(sessionId,'tool_complete',{data:tool});
    }
    async receiveDelegationNotice(sessionId, message) {
        let added = false;
        await this.mutate(() => {
            const conversation = this.entry(sessionId).conversation;
            if (message.role !== 'system' || message.metadata?.reportedTaskCompletion !== true ||
                message.metadata?.taskLifecycle?.action !== 'completed' || !message.id)
                throw new Error('Invalid delegated completion notice');
            const index = conversation.messages.findIndex(item => item.id === message.id);
            if (index >= 0) {
                const previous = conversation.messages[index];
                const before = previous.metadata?.taskLifecycle, after = message.metadata.taskLifecycle;
                if (before?.taskId !== after.taskId || JSON.stringify(before?.navigation) !== JSON.stringify(after.navigation))
                    throw new Error('Delegated completion identity changed');
                if (before?.ticketId || !/^[A-Z][A-Z0-9]*-[1-9][0-9]*$/.test(after.ticketId || '')) return;
                message = {...message, timestamp:previous.timestamp};
                conversation.messages[index] = {...message,sessionId};
            } else conversation.messages.push({...message, sessionId});
            conversation.lastActivity = new Date(); added = true;
        });
        if (added) this.emit(sessionId, 'message_added', {message: clone({...message, sessionId}), data: clone({...message, sessionId})});
    }
    async publish(sessionId, event) {
        if (event.type === 'text_delta') {
            this.emit(sessionId, 'text_delta', { delta: event.delta });
            return;
        }
        await this.mutate(() => {
            const entry = this.entry(sessionId), conversation = entry.conversation;
            if (event.type === 'thread') {
                entry.threadId = event.threadId;
                return;
            }
            conversation.lastActivity = new Date();
            if (event.type === 'message_added') {
                const nativeUser = event.message.role === 'user' && event.message.metadata?.nativeThreadId === entry.threadId &&
                    (typeof event.message.metadata?.nativeTurnId === 'string' || typeof event.message.metadata?.nativeRealtimeSessionId === 'string') && event.message.metadata?.nativeItemId === event.message.id;
                if ((!nativeUser && event.message.role !== 'assistant') || !event.message.id || typeof event.message.content !== 'string')
                    throw new Error('Invalid native assistant message');
                const message = { ...event.message, sessionId };
                const index = conversation.messages.findIndex(item => item.id === message.id);
                if (index < 0)
                    conversation.messages.push(message);
                else
                    conversation.messages[index] = message;
            }
            else {
                if (!event.tool.id || !event.tool.presentation?.resolvedToolId)
                    throw new Error('Invalid native tool record');
                const index = conversation.toolExecutions.findIndex(tool => tool.id === event.tool.id);
                if (index < 0)
                    conversation.toolExecutions.push(event.tool);
                else
                    conversation.toolExecutions[index] = NativeSessionStore.mergeTool(conversation.toolExecutions[index], event.tool);
                if (event.type === 'tool_error')
                    conversation.sessionContext.hasError = true;
            }
        });
        if (event.type === 'message_added')
            this.emit(sessionId, event.type, { message: clone(event.message), data: clone(event.message) });
        else if (event.type !== 'thread')
            this.emit(sessionId, event.type, { data: clone(event.tool) });
    }
    assertCanRun(sessionId, text) {
        if (this.closed) throw new Error('This local computer is closed');
        this.entry(sessionId);
        if (this.voiceRunners.size) throw new Error('End the voice session before sending a typed message.');
        if (!text.trim() || text.length > 16000)
            throw new Error('Enter a message of at most 16000 characters');
        if (!this.state().provider_connected && !this.entry(sessionId).conversation.sessionContext.providerSettings?.chatEndpointId)
            throw new Error('Connect your ChatGPT account first');
        if (this.active.size && (!this.textTurns.has(sessionId) || this.textTurns.get(sessionId).closed))
            throw new Error('Wait for the running chat to finish');
    }
    async followUp(sessionId, text, clientMessageId, accepted, attachments) {
        const lane = this.textTurns.get(sessionId);
        if (!lane || lane.closed || (!attachments?.length && lane.runner && !lane.runner.followUp)) throw new Error('The running provider cannot receive follow-ups');
        if (lane.pending.length >= 32) throw new Error('Too many pending follow-ups');
        const message = { id: this.uuid(), role: 'user', content: text, timestamp: new Date(), sessionId,
            status: 'sent', clientMessageId: clientMessageId ?? this.uuid(), metadata: { nativeDelivery: 'pending', ...this.userAuthorMetadata() }, ...(attachments?.length ? { attachments } : {}) };
        // Reserve ordering before persistence yields. The active owner waits for this tail.
        lane.pending.push(message);
        let saved, saveFailed;
        const receipt = new Promise((resolve, reject) => { saved = resolve; saveFailed = reject; });
        void receipt.catch(() => {});
        lane.receipts.set(message.clientMessageId, { text, attachments, receipt });
        const saving = lane.saves.then(async () => {
            await this.mutate(() => {
                const conversation = this.entry(sessionId).conversation;
                conversation.messages.push(message); conversation.lastActivity = message.timestamp;
            });
            this.emit(sessionId, 'message_added', { message: clone(message), data: clone(message) });
            saved();
            accepted?.();
        });
        lane.saves = saving.catch(error => { saveFailed(error); });
        const operation = lane.tail.then(async () => {
            await saving;
            if (attachments?.length || !lane.runner || lane.controller.signal.aborted || lane.pending[0] !== message) return;
            // Mark attempts before crossing the native boundary. An uncertain steer
            // stays saved and must not be blindly replayed after cancellation.
            await this.mutate(() => { this.entry(sessionId).conversation.messages.find(item => item.id === message.id).metadata.nativeDelivery = 'unconfirmed'; });
            const delivered = await lane.runner.followUp(text, message.clientMessageId);
            await this.mutate(() => { this.entry(sessionId).conversation.messages.find(item => item.id === message.id).metadata.nativeDelivery = delivered ? 'delivered' : 'pending'; });
            if (delivered) lane.pending.splice(lane.pending.indexOf(message), 1);
        });
        lane.tail = operation.catch(error => {
            saveFailed(error);
            lane.error = error;
            this.emit(sessionId, 'provider_error', { message: error instanceof Error ? error.message : 'Follow-up delivery failed' });
        });
        return operation;
    }
    async run(sessionId, text, clientMessageId, accepted, attachments) {
        const finishing = this.textTurns.get(sessionId);
        // Final-message persistence can yield after the lane closes. A human
        // follow-up in that window must wait for release, not fail or fork a runner.
        if (finishing?.closed) {
            const stoppedBeforeWait = finishing.controller.signal.aborted;
            await finishing.released;
            if (!stoppedBeforeWait && finishing.controller.signal.aborted)
                throw new Error('Stopped. Your files are saved.');
            return this.run(sessionId, text, clientMessageId, accepted, attachments);
        }
        if (clientMessageId) {
            const reserved = this.textTurns.get(sessionId)?.receipts.get(clientMessageId);
            if (reserved) {
                if (reserved.text !== text || JSON.stringify(reserved.attachments ?? []) !== JSON.stringify(attachments ?? [])) throw new Error('Client message identifier already has different content');
                await reserved.receipt; accepted?.(); return;
            }
            if (this.hasAcceptedMessage(sessionId, clientMessageId, text, attachments)) { accepted?.(); return; }
        }
        this.assertCanRun(sessionId, text);
        if (this.textTurns.has(sessionId)) return this.followUp(sessionId, text, clientMessageId, accepted, attachments);
        const timing = this.createTiming();
        timing.mark('accepted');
        const controller = new AbortController();
        this.active.set(sessionId, controller);
        let release;
        const released = new Promise(resolve => { release = resolve; });
        const lane = { controller, pending: this.entry(sessionId).conversation.messages.filter(message => message.metadata?.nativeDelivery === 'pending'), tail: Promise.resolve(), saves: Promise.resolve(), runner: null, closed: false, receipts: new Map(), released };
        const recovered = [...lane.pending];
        let saved, saveFailed;
        const receipt = new Promise((resolve, reject) => { saved = resolve; saveFailed = reject; });
        void receipt.catch(() => {});
        if (clientMessageId) lane.receipts.set(clientMessageId, { text, attachments, receipt });
        this.textTurns.set(sessionId, lane);
        let stopped = false;
        let eventWrites = Promise.resolve();
        try {
            const authored = this.userAuthorMetadata();
            const message = { id: this.uuid(), role: 'user', content: text, timestamp: new Date(), sessionId, status: 'sent', ...(clientMessageId ? { clientMessageId } : {}), ...(attachments?.length ? { attachments } : {}), ...(authored.author ? { metadata: authored } : {}) };
            await this.mutate(() => {
                const entry = this.entry(sessionId), conversation = entry.conversation;
                entry.interrupted = true;
                conversation.messages.push(message);
                conversation.lastActivity = message.timestamp;
                if (conversation.messages.length === 1 && !conversation.taskId) {
                    conversation.title = text.slice(0, 100);
                    conversation.sessionContext.titleSource = 'first_message';
                }
            });
            saved();
            timing.mark('message_saved');
            this.emit(sessionId, 'message_added', { message: clone(message), data: clone(message) });
            this.emit(sessionId, 'active_chats_changed');
            this.emit(sessionId, 'session_title_updated', { title: this.entry(sessionId).conversation.title });
            this.emit(sessionId, 'message_start');
            accepted?.();
            let assistantPublished = false;
            const prepared = this.preparedVoiceRunners.get(sessionId);
            const publish = event => {
                if (event.type === 'message_added')
                    assistantPublished = true;
                eventWrites = eventWrites.then(() => this.publish(sessionId, event));
                void eventWrites.catch(() => { });
                return eventWrites;
            };
            const runner = prepared?.runner ?? this.runner({ sessionId, workingDirectory: this.entry(sessionId).conversation.sessionContext?.workingDirectory, clientMessageId, threadId: this.entry(sessionId).threadId, timing, taskId: this.entry(sessionId).conversation.taskId }, publish);
            if (prepared) prepared.publish = publish;
            lane.runner = runner;
            let output;
            try {
                if (recovered.length) {
                    lane.pending.splice(recovered.length, 0, message);
                    await this.mutate(() => { this.entry(sessionId).conversation.messages.find(item => item.id === message.id).metadata = { nativeDelivery: 'pending' }; });
                } else output = await runner.run(text, controller.signal, clientMessageId, attachments);
                // A follow-up accepted while startup/final publication was in flight
                // uses the same runner/thread as soon as steering is no longer possible.
                while (true) {
                    const tail = lane.tail;
                    await tail;
                    if (tail !== lane.tail) continue;
                    if (controller.signal.aborted) throw new Error('Stopped');
                    const pending = lane.pending.shift();
                    if (!pending) { lane.closed = true; if (lane.error) throw lane.error; break; }
                    const saved = this.entry(sessionId).conversation.messages.find(item => item.id === pending.id);
                    if (saved?.metadata?.nativeDelivery !== 'pending') continue;
                    await this.mutate(() => { this.entry(sessionId).conversation.messages.find(item => item.id === pending.id).metadata.nativeDelivery = 'unconfirmed'; });
                    output = await runner.run(pending.content, controller.signal, pending.clientMessageId, pending.attachments);
                    await this.mutate(() => { this.entry(sessionId).conversation.messages.find(item => item.id === pending.id).metadata.nativeDelivery = 'delivered'; });
                }
                if (prepared) this.preparedVoiceRunners.delete(sessionId);
            } finally { if (prepared) prepared.publish = event => this.publish(sessionId, event); }
            await eventWrites;
            if (controller.signal.aborted)
                throw new Error('Stopped');
            if (!assistantPublished && typeof output === 'string' && output) {
                await this.publish(sessionId, { type: 'message_added', message: {
                        id: this.uuid(), role: 'assistant', content: output, timestamp: new Date(), sessionId, messageType: 'message', finalized: true,
                    } });
            }
            await this.mutate(() => { this.entry(sessionId).interrupted = false; });
            this.emit(sessionId, 'message_stream_end');
            this.emit(sessionId, 'session_finalized');
            timing.mark('complete');
        }
        catch (error) {
            saveFailed(error);
            await eventWrites.catch(() => { });
            stopped = controller.signal.aborted;
            timing.mark(stopped ? 'stopped' : 'error');
            if (!stopped && error instanceof Error && error.name === 'MobileComputerInterruptedError') {
                // Keep the actual interruption and safe recovery guidance in history.
                // message_added is the sole presentation path; provider_error would
                // synthesize a second, transient assistant message in the renderer.
                await this.publish(sessionId, { type: 'message_added', message: {
                    id: this.uuid(), role: 'assistant', content: error.message,
                    timestamp: new Date(), sessionId, messageType: 'message', finalized: true,
                    metadata: { executionInterrupted: true },
                } });
            } else if (!stopped) {
                // Settings can change before the WebView rehydrates this turn.
                const settings = this.sessions.get(sessionId)?.conversation.sessionContext?.providerSettings;
                this.emit(sessionId, 'provider_error', {
                    message: error instanceof Error ? error.message : 'Provider failed',
                    ...(settings?.useModelProxy && settings.chatEndpointId && settings.chatProvider && settings.chatModel
                        ? { provider: settings.chatProvider, model: settings.chatModel } : {}),
                });
            }
            this.emit(sessionId, 'session_stop', { reason: stopped ? 'user' : 'error' });
            throw error;
        }
        finally {
            lane.closed = true;
            await lane.tail;
            this.textTurns.delete(sessionId);
            this.active.delete(sessionId);
            this.emit(sessionId, 'active_chats_changed');
            release();
        }
    }
    async close() {
        this.closed = true;
        for (const id of this.active.keys()) this.stop(id);
        const deadline = Date.now() + 10000;
        while (this.active.size) {
            if (Date.now() >= deadline) throw new Error('Computer work has not stopped; retry deletion');
            await new Promise(resolve => setTimeout(resolve, 25));
        }
        await this.writes;
    }
    stop(sessionId) { this.entry(sessionId); this.active.get(sessionId)?.abort(); }
}
exports.NativeSessionStore = NativeSessionStore;

"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createSessionEventsSseLifecycle = createSessionEventsSseLifecycle;
/** Owns writes and idempotent cleanup for one session-events SSE response. */
function createSessionEventsSseLifecycle(options) {
    const maxFailures = options.maxConsecutiveFailures ?? 3;
    let disconnected = false;
    let consecutiveFailures = 0;
    const disconnect = (closeResponse = false) => {
        if (disconnected)
            return;
        disconnected = true;
        try { options.cleanup(); } catch (error) { options.onWriteFailure(error, 1, maxFailures); }
        if (closeResponse) {
            try { options.closeResponse(); } catch (error) { options.onWriteFailure(error, 1, maxFailures); }
        }
    };
    const writeEvent = (event) => {
        // Subscriber removal cannot cancel callbacks that were already queued.
        if (disconnected)
            return false;
        if (options.isConnectionClosed()) {
            disconnect();
            return false;
        }
        try {
            if (!options.writeEvent(event)) {
                if (options.isConnectionClosed()) {
                    disconnect();
                    return false;
                }
                throw new Error('Failed to write SSE payload');
            }
            consecutiveFailures = 0;
            return true;
        }
        catch (error) {
            consecutiveFailures += 1;
            options.onWriteFailure(error, consecutiveFailures, maxFailures);
            if (consecutiveFailures >= maxFailures) {
                options.onFailureLimit();
                disconnect(true);
            }
            return false;
        }
    };
    const writeKeepAlive = () => {
        if (disconnected)
            return false;
        if (options.isConnectionClosed()) {
            disconnect();
            return false;
        }
        if (!options.writeComment()) {
            disconnect(true);
            return false;
        }
        return true;
    };
    return {
        disconnect,
        isDisconnected: () => disconnected,
        writeEvent,
        writeKeepAlive,
    };
}
