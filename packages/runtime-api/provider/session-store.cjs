const { resolveCodexUserInput } = require('./codex-adapter.cjs');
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
    agentId;
    deviceId;
    state;
    persistence;
    runner;
    uuid;
    createTiming;
    approvalTimeoutMs;
    sessions = new Map();
    active = new Map();
    eventStream = new SessionEventStream();
    writes = Promise.resolve();
    approvals = new Map();
    constructor(agentId, deviceId, state, persistence, runner, uuid, createTiming, approvalTimeoutMs) {
        this.agentId = agentId;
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
        const sanitize = options.sanitize ?? (value => value);
        const normalize = options.normalizeMetadata ?? (value => value);
        const result = sanitize(entry.content ?? '');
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
            toolName, presentation, arguments: sanitize(entry.arguments ?? {}), result,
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
        const store = new NativeSessionStore(options.agentId, options.deviceId, options.state, options.persistence, options.runner, options.uuid, options.timing ?? (() => ({ mark() { } })), options.approvalTimeoutMs ?? 600000);
        const saved = await options.persistence.load();
        if (saved != null) {
            const snapshot = saved;
            if (snapshot.version !== 1 || !Array.isArray(snapshot.sessions) || snapshot.sessions.length > 100 || JSON.stringify(saved).length > 8_000_000)
                throw new Error('Invalid saved sessions');
            for (const entry of snapshot.sessions) {
                const conversation = entry?.conversation;
                if (!conversation || typeof conversation.id !== 'string' || conversation.agentId !== options.agentId ||
                    conversation.sessionContext?.deviceId !== options.deviceId || !Array.isArray(conversation.messages) || !Array.isArray(conversation.toolExecutions) ||
                    (entry.threadId !== undefined && typeof entry.threadId !== 'string') || store.sessions.has(conversation.id))
                    throw new Error('Saved session scope is invalid');
                // A stored question is a UI projection; a restarted process has no original RPC waiter.
                if (conversation.pausedAction?.userInputRequest) conversation.pausedAction = null;
                if (Array.isArray(conversation.pendingApprovals))
                    conversation.pendingApprovals = conversation.pendingApprovals.filter(item => !item.userInputRequest);
                store.sessions.set(conversation.id, { ...entry, conversation: restore(conversation) });
            }
        }
        return store;
    }
    publishLiveStream(sessionId, stream) {
        this.emit(sessionId, 'live_stream_event', { agentId: this.agentId, event: stream });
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
                if (JSON.stringify(snapshot).length > 8_000_000)
                    throw new Error('Chat storage is full');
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
    async create() {
        return this.mutate(() => {
            if (this.sessions.size >= 100)
                throw new Error('Chat limit reached');
            const id = this.uuid(), now = new Date(), state = this.state();
            if (this.sessions.has(id))
                throw new Error('Duplicate session identifier');
            const conversation = {
                id, agentId: this.agentId, agentName: state.assistant_name, sessionPath: '',
                startTime: now, lastActivity: now, title: 'New chat', messages: [], toolExecutions: [],
                sessionContext: { deviceId: this.deviceId, channel: 'local',
                    providerSettings: { chatProvider: 'codex', chatModel: state.model } },
            };
            this.sessions.set(id, { conversation });
            return restore(conversation);
        });
    }
    async requestToolApproval(sessionId, id, input, signal) {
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
                conversation.pausedAction = { id, type: 'tool', status: 'pending', createdAt: new Date(), agentId: this.agentId, sessionId,
                    message: typeof tool.metadata?.toolReason === 'string' ? tool.metadata.toolReason : undefined,
                    tool: { name: tool.toolName, presentation: tool.presentation, arguments: clone(tool.arguments), metadata: clone(tool.metadata ?? {}) } };
                conversation.pendingApprovals = [conversation.pausedAction];
            });
            this.emit(sessionId, 'tool_start', { data: clone(tool) });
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
                        conversation.pausedAction = { id, type: 'manual', status: 'pending', createdAt: new Date(),
                            agentId: this.agentId, sessionId, userInputRequest: clone(question),
                            message: question.questions.map(item => item.question).join('\n') };
                        conversation.pendingApprovals = [conversation.pausedAction];
                    });
                    this.emit(sessionId, 'history_refresh');
                    if (signal.aborted) abort();
                    const response = await decision;
                    if (!response || signal.aborted) throw new Error('User input cancelled');
                    return response;
                } finally {
                    signal.removeEventListener('abort', abort);
                    this.approvals.delete(id);
                    await this.mutate(() => {
                        if (conversation.pausedAction?.id === id) conversation.pausedAction = null;
                        conversation.pendingApprovals = (conversation.pendingApprovals ?? []).filter(item => item.id !== id);
                    });
                    this.emit(sessionId, 'history_refresh');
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
    conversation(sessionId) { return restore(this.entry(sessionId).conversation); }
    summaries() {
        return [...this.sessions.values()].map(({ conversation, interrupted }) => ({
            id: conversation.id, sessionId: conversation.id, agentId: this.agentId, agentName: conversation.agentName,
            title: conversation.title, lastActivity: conversation.lastActivity, createdAt: conversation.startTime,
            updatedAt: conversation.lastActivity, messageCount: conversation.messages.length, toolExecutionCount: conversation.toolExecutions.length,
            hasErrors: Boolean(conversation.sessionContext.hasError), status: this.active.has(conversation.id) ? 'active' : 'completed',
            executionStatus: this.active.has(conversation.id) ? 'running' : interrupted ? 'interrupted' : 'completed',
            sessionContext: conversation.sessionContext,
        })).sort((a, b) => new Date(b.lastActivity).getTime() - new Date(a.lastActivity).getTime());
    }
    activeSummaries() {
        return this.summaries().filter(summary => this.active.has(summary.id)).map(summary => ({
            streamId: `mobile:${summary.id}`, sessionId: summary.id, agentId: this.agentId, agentName: summary.agentName,
            title: summary.title, startTime: new Date(summary.createdAt).getTime(), lastActivity: new Date(summary.lastActivity).getTime(),
            status: 'active', executionStatus: 'running', hasErrors: summary.hasErrors, provider: 'codex',
        }));
    }
    isActive(sessionId) { return this.active.has(sessionId); }
    hasAcceptedMessage(sessionId, clientMessageId, text) {
        const existing = this.entry(sessionId).conversation.messages.find(message => message.role === 'user' && message.clientMessageId === clientMessageId);
        if (existing && existing.content !== text)
            throw new Error('Client message identifier already has different content');
        return Boolean(existing);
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
                if (event.message.role !== 'assistant' || !event.message.id || typeof event.message.content !== 'string')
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
        this.entry(sessionId);
        if (!text.trim() || text.length > 16000)
            throw new Error('Enter a message of at most 16000 characters');
        if (!this.state().provider_connected)
            throw new Error('Connect your ChatGPT account first');
        if (this.active.size)
            throw new Error('Wait for the running chat to finish');
    }
    async run(sessionId, text, clientMessageId, accepted) {
        this.assertCanRun(sessionId, text);
        const timing = this.createTiming();
        timing.mark('accepted');
        const controller = new AbortController();
        this.active.set(sessionId, controller);
        let stopped = false;
        let eventWrites = Promise.resolve();
        try {
            const message = { id: this.uuid(), role: 'user', content: text, timestamp: new Date(), sessionId, status: 'sent', ...(clientMessageId ? { clientMessageId } : {}) };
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
            timing.mark('message_saved');
            this.emit(sessionId, 'message_added', { message: clone(message), data: clone(message) });
            this.emit(sessionId, 'active_chats_changed');
            this.emit(sessionId, 'session_title_updated', { title: this.entry(sessionId).conversation.title });
            this.emit(sessionId, 'message_start');
            accepted?.();
            let assistantPublished = false;
            const runner = this.runner({ sessionId, clientMessageId, threadId: this.entry(sessionId).threadId, timing, taskId: this.entry(sessionId).conversation.taskId }, event => {
                if (event.type === 'message_added')
                    assistantPublished = true;
                eventWrites = eventWrites.then(() => this.publish(sessionId, event));
                void eventWrites.catch(() => { });
                return eventWrites;
            });
            const output = await runner.run(text, controller.signal);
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
            await eventWrites.catch(() => { });
            stopped = controller.signal.aborted;
            timing.mark(stopped ? 'stopped' : 'error');
            if (!stopped)
                this.emit(sessionId, 'provider_error', { message: error instanceof Error ? error.message : 'Provider failed' });
            this.emit(sessionId, 'session_stop', { reason: stopped ? 'user' : 'error' });
            throw error;
        }
        finally {
            this.active.delete(sessionId);
            this.emit(sessionId, 'active_chats_changed');
        }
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
