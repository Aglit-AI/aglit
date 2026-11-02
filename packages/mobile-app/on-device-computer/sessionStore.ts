import { COMPUTER_APP_ICONS, COMPUTER_TOOL_ICONS } from '@aglit-ai/types';
import { startMobileTurnTiming, type MobileTurnTiming } from './mobileTurnTiming';
import { nativeActivityIdentity } from './nativeActivityStreams';
import { MOBILE_TOOL_APPROVAL_TIMEOUT_MS } from './toolTrust';
import type { ActiveSessionSnapshot, LiveStream, SessionConversation, SessionMessage, ToolExecutionRecord } from '@aglit-ai/types';

export type NativeSessionSnapshot = {
  version: 1;
  sessions: Array<{ conversation: SessionConversation; threadId?: string; interrupted?: boolean }>;
};
export type NativeSessionPersistence = {
  load(): Promise<unknown>;
  save(snapshot: NativeSessionSnapshot): Promise<void>;
};
export type NativeSessionEvent = { type: string; sessionId: string; timestamp: string; [key: string]: unknown };
export type NativeProviderEvent =
  | { type: 'text_delta'; delta: string }
  | { type: 'message_added'; message: SessionMessage }
  | { type: 'tool_start' | 'tool_complete' | 'tool_error'; tool: ToolExecutionRecord }
  | { type: 'thread'; threadId: string };
export type NativeSessionRunner = { run(message: string, signal: AbortSignal): Promise<string | void> };
export type NativeSessionRunnerFactory = (
  session: { sessionId: string; threadId?: string; timing?: MobileTurnTiming; taskId?: string },
  publish: (event: NativeProviderEvent) => Promise<void>,
) => NativeSessionRunner;

export type NativeHarnessEvent =
  | { type: 'text_delta'; delta: string; id?: string }
  | { type: 'message'; id: string; text: string }
  | { type: 'reasoning'; id: string; text: string }
  | { type: 'tool_start'; id: string; input: Record<string, unknown>; toolName?: string; toolReason?: string; riskScore?: number }
  | { type: 'tool_complete'; id: string; input: Record<string, unknown>; result: unknown; toolName?: string; toolReason?: string; riskScore?: number }
  | { type: 'tool_error'; id: string; input?: Record<string, unknown>; error: string; toolName?: string; toolReason?: string; riskScore?: number }
  | { type: 'thread'; threadId: string };

/** Converts actual harness receipts to the existing Aglit timeline DTOs. */
export function normalizeNativeHarnessEvents(publish: (event: NativeProviderEvent) => Promise<void>) {
  const tools = new Map<string, ToolExecutionRecord>();
  return async (event: NativeHarnessEvent): Promise<void> => {
    if (event.type === 'text_delta' || event.type === 'thread') { await publish(event); return; }
    if (event.type === 'message' || event.type === 'reasoning') {
      await publish({ type: 'message_added', message: {
        id: event.id, role: 'assistant', content: event.text, timestamp: new Date(), messageType: event.type === 'reasoning' ? 'thought' : 'message', finalized: true, ...(event.type === 'reasoning' ? { isReasoning: true } : {}),
      } });
      return;
    }
    const previous = tools.get(event.id), input = event.input ?? previous?.arguments ?? {};
    const action = typeof input.action === 'string' ? input.action : 'local_tool';
    const toolReason = event.toolReason?.trim() || previous?.metadata?.toolReason;
    const previewsDesktop = ['browser_navigate', 'browser_inspect', 'browser_click', 'browser_type', 'browser_back', 'browser_tab_open', 'browser_tab_close', 'browser_tab_select'].includes(action);
    const activity = nativeActivityIdentity(action, typeof input.path === 'string' ? input.path : undefined);
    const toolName = event.toolName === 'p1_task' || event.toolName === 'p1_system' ? event.toolName : 'mini_computer.local_tool';
    const displayName = toolName === 'p1_system' ? 'System' : toolName === 'p1_task' ? 'Tasks' : action.startsWith('files_') || action.startsWith('photos_') ? 'Files' : action.startsWith('browser_') ? 'Browser' : action === 'terminal_execute' ? 'Terminal' : 'Computer';
    const completed = event.type !== 'tool_start', failed = event.type === 'tool_error';
    const record: ToolExecutionRecord = {
      id: event.id, toolName, arguments: input,
      result: event.type === 'tool_complete' ? event.result : failed ? { error: event.error } : null,
      isError: failed, timestamp: previous?.timestamp ?? new Date(), filePath: '',
      ...(completed && previous ? { duration: Date.now() - previous.timestamp.getTime() } : {}),
      presentation: { resolvedToolId: toolName, displayName, ...(toolName === 'p1_task' ? {} : { appIcon: action.startsWith('browser_') ? COMPUTER_APP_ICONS.safari : action.startsWith('files_') || action.startsWith('photos_') ? COMPUTER_TOOL_ICONS.file : action === 'terminal_execute' ? COMPUTER_TOOL_ICONS.terminal : COMPUTER_APP_ICONS.apple }), actionLabel: action.replace(/_/g, ' '), ...(previewsDesktop || activity ? { previewKind: 'live_stream' as const } : {}) },
      toolExecutionContext: { resolvedToolId: toolName, status: completed ? failed ? 'error' : 'completed' : 'executing', source: 'mcp' },
      // Browser frames are captured from the actual owned browser window after completion.
      metadata: { isExecuting: !completed, action, ...(toolReason ? { toolReason } : {}), ...(event.riskScore !== undefined ? { riskScore: event.riskScore } : {}), ...(activity ?? {}), ...(previewsDesktop ? {
        streamId: 'mobile-browser', appId: 'app.aglit.mobile-browser', appName: 'Browser', windowId: 'mobile-browser', windowName: 'Browser',
      } : {}) }, provider: 'codex', source: 'automation',
    };
    tools.set(event.id, record);
    try { await publish({ type: event.type, tool: record }); }
    finally { if (completed) tools.delete(event.id); }
  };
}

function clone<T>(value: T): T { return JSON.parse(JSON.stringify(value)) as T; }
function restore(conversation: SessionConversation): SessionConversation {
  const result = clone(conversation);
  result.startTime = new Date(result.startTime); result.lastActivity = new Date(result.lastActivity);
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
export class NativeSessionStore {
  private sessions = new Map<string, NativeSessionSnapshot['sessions'][number]>();
  private active = new Map<string, AbortController>();
  private listeners = new Set<(event: NativeSessionEvent) => void>();
  private writes: Promise<unknown> = Promise.resolve();
  private approvals = new Map<string, { sessionId: string; decide(approved: boolean): void }>();

  private constructor(
    readonly agentId: string, readonly deviceId: string,
    private readonly state: () => { assistant_name: string; model: string; provider_connected: boolean },
    private readonly persistence: NativeSessionPersistence,
    private readonly runner: NativeSessionRunnerFactory,
    private readonly uuid: () => string,
  ) {}

  static async open(options: {
    agentId: string; deviceId: string; state: NativeSessionStore['state'];
    persistence: NativeSessionPersistence; runner: NativeSessionRunnerFactory; uuid(): string;
  }) {
    const store = new NativeSessionStore(options.agentId, options.deviceId, options.state, options.persistence, options.runner, options.uuid);
    const saved = await options.persistence.load();
    if (saved != null) {
      const snapshot = saved as NativeSessionSnapshot;
      if (snapshot.version !== 1 || !Array.isArray(snapshot.sessions) || snapshot.sessions.length > 100 || JSON.stringify(saved).length > 8_000_000) throw new Error('Invalid saved mobile sessions');
      for (const entry of snapshot.sessions) {
        const conversation = entry?.conversation;
        if (!conversation || typeof conversation.id !== 'string' || conversation.agentId !== options.agentId ||
            conversation.sessionContext?.deviceId !== options.deviceId || !Array.isArray(conversation.messages) || !Array.isArray(conversation.toolExecutions) ||
            (entry.threadId !== undefined && typeof entry.threadId !== 'string') || store.sessions.has(conversation.id)) throw new Error('Saved mobile session scope is invalid');
        store.sessions.set(conversation.id, { ...entry, conversation: restore(conversation) });
      }
    }
    return store;
  }

  publishLiveStream(sessionId: string, stream: LiveStream) {
    this.emit(sessionId, 'live_stream_event', { agentId: this.agentId, event: stream });
  }
  subscribe(listener: (event: NativeSessionEvent) => void) { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  private emit(sessionId: string, type: string, payload: Record<string, unknown> = {}) {
    const event = { ...payload, type, sessionId, timestamp: new Date().toISOString() };
    for (const listener of this.listeners) listener(event);
  }
  private entry(sessionId: string) {
    const entry = this.sessions.get(sessionId);
    if (!entry) throw new Error('Unknown mobile session');
    return entry;
  }
  private mutate<T>(operation: () => T): Promise<T> {
    const pending = this.writes.then(async () => {
      const before = clone([...this.sessions.entries()]);
      try {
        const result = operation();
        const snapshot: NativeSessionSnapshot = { version: 1, sessions: clone([...this.sessions.values()]) };
        if (JSON.stringify(snapshot).length > 8_000_000) throw new Error('Mobile chat storage is full');
        await this.persistence.save(snapshot);
        return result;
      } catch (error) {
        this.sessions = new Map(before.map(([id, entry]) => [id, { ...entry, conversation: restore(entry.conversation) }]));
        throw error;
      }
    });
    this.writes = pending.catch(() => {});
    return pending;
  }

  async create() {
    return this.mutate(() => {
      if (this.sessions.size >= 100) throw new Error('Mobile chat limit reached');
      const id = this.uuid(), now = new Date(), state = this.state();
      if (this.sessions.has(id)) throw new Error('Duplicate session identifier');
      const conversation: SessionConversation = {
        id, agentId: this.agentId, agentName: state.assistant_name, sessionPath: '',
        startTime: now, lastActivity: now, title: 'New chat', messages: [], toolExecutions: [],
        sessionContext: { deviceId: this.deviceId, channel: 'local',
          providerSettings: { chatProvider: 'codex', chatModel: state.model } },
      };
      this.sessions.set(id, { conversation });
      return restore(conversation);
    });
  }
  async requestToolApproval(sessionId: string, id: string, input: Readonly<{ action: string }>, signal: AbortSignal): Promise<boolean> {
    if (signal.aborted || this.approvals.has(id)) return false;
    const conversation = this.entry(sessionId).conversation;
    const tool = conversation.toolExecutions.find(record => record.id === id);
    if (!tool || JSON.stringify(tool.arguments) !== JSON.stringify(input)) throw new Error('Approval does not match the pending tool');
    let decide!: (approved: boolean) => void;
    const decision = new Promise<boolean>(resolve => { decide = resolve; });
    this.approvals.set(id, { sessionId, decide });
    const reject = () => decide(false);
    signal.addEventListener('abort', reject, { once: true });
    const timeout = setTimeout(reject, MOBILE_TOOL_APPROVAL_TIMEOUT_MS);
    try {
      await this.mutate(() => {
        tool.metadata = { ...tool.metadata, status: 'pending_approval', isExecuting: false };
        conversation.pausedAction = { id, type: 'tool', status: 'pending', createdAt: new Date(), agentId: this.agentId, sessionId,
          message: typeof tool.metadata?.toolReason === 'string' ? tool.metadata.toolReason : undefined,
          tool: { name: tool.toolName, presentation: tool.presentation!, arguments: clone(tool.arguments), metadata: clone(tool.metadata ?? {}) } };
        conversation.pendingApprovals = [conversation.pausedAction];
      });
      this.emit(sessionId, 'tool_start', { data: clone(tool) });
      if (signal.aborted) reject();
      const approved = await decision;
      return approved && !signal.aborted;
    } finally {
      clearTimeout(timeout); signal.removeEventListener('abort', reject); this.approvals.delete(id);
      await this.mutate(() => {
        conversation.pausedAction = null; conversation.pendingApprovals = [];
        tool.metadata = { ...tool.metadata, status: 'executing', isExecuting: true };
      });
      this.emit(sessionId, 'tool_start', { data: clone(tool) });
    }
  }
  decideToolApproval(sessionId: string, id: string, approved: boolean) {
    this.entry(sessionId);
    const pending = this.approvals.get(id);
    if (!pending || pending.sessionId !== sessionId) throw new Error('No pending approval in this chat');
    this.approvals.delete(id);
    pending.decide(approved);
  }
  isBusy() { return this.active.size > 0; }
  async setChatTitle(sessionId: string, title: string) {
    if (typeof title !== 'string' || !title.trim() || title.trim().length > 100) throw new Error('Enter a chat title of at most 100 characters');
    const normalizedTitle = title.trim();
    await this.mutate(() => {
      const conversation = this.entry(sessionId).conversation;
      // A linked task owns its title; ordinary chat initialization cannot rename it.
      if (conversation.taskId) return;
      conversation.title = normalizedTitle;
      conversation.sessionContext.titleSource = 'explicit';
    });
    const persistedTitle = this.entry(sessionId).conversation.title;
    this.emit(sessionId, 'session_title_updated', { title: persistedTitle });
    return { action: 'set_chat_title', success: true, title: persistedTitle };
  }
  async bindTask(sessionId: string, task: { id: string; name: string; ticketId: string }) {
    await this.mutate(() => {
      const conversation = this.entry(sessionId).conversation;
      if (conversation.taskId && conversation.taskId !== task.id) throw new Error('Chat already belongs to another task');
      conversation.taskId = task.id; conversation.title = task.name;
      Object.assign(conversation.sessionContext, { taskId: task.id, taskName: task.name, ticketId: task.ticketId, titleSource: 'task' });
    });
  }
  conversation(sessionId: string) { return restore(this.entry(sessionId).conversation); }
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
  activeSummaries(): ActiveSessionSnapshot[] {
    return this.summaries().filter(summary => this.active.has(summary.id)).map(summary => ({
      streamId: `mobile:${summary.id}`, sessionId: summary.id, agentId: this.agentId, agentName: summary.agentName,
      title: summary.title, startTime: new Date(summary.createdAt).getTime(), lastActivity: new Date(summary.lastActivity).getTime(),
      status: 'active', executionStatus: 'running', hasErrors: summary.hasErrors, provider: 'codex',
    }));
  }
  isActive(sessionId: string) { return this.active.has(sessionId); }
  hasAcceptedMessage(sessionId: string, clientMessageId: string, text: string) {
    const existing = this.entry(sessionId).conversation.messages.find(message => message.role === 'user' && message.clientMessageId === clientMessageId);
    if (existing && existing.content !== text) throw new Error('Client message identifier already has different content');
    return Boolean(existing);
  }
  private async publish(sessionId: string, event: NativeProviderEvent) {
    if (event.type === 'text_delta') { this.emit(sessionId, 'text_delta', { delta: event.delta }); return; }
    await this.mutate(() => {
      const entry = this.entry(sessionId), conversation = entry.conversation;
      if (event.type === 'thread') { entry.threadId = event.threadId; return; }
      conversation.lastActivity = new Date();
      if (event.type === 'message_added') {
        if (event.message.role !== 'assistant' || !event.message.id || typeof event.message.content !== 'string') throw new Error('Invalid native assistant message');
        const message = { ...event.message, sessionId };
        const index = conversation.messages.findIndex(item => item.id === message.id);
        if (index < 0) conversation.messages.push(message); else conversation.messages[index] = message;
      } else {
        if (!event.tool.id || !event.tool.presentation?.resolvedToolId) throw new Error('Invalid native tool record');
        const index = conversation.toolExecutions.findIndex(tool => tool.id === event.tool.id);
        if (index < 0) conversation.toolExecutions.push(event.tool); else conversation.toolExecutions[index] = event.tool;
        if (event.type === 'tool_error') conversation.sessionContext.hasError = true;
      }
    });
    if (event.type === 'message_added') this.emit(sessionId, event.type, { message: clone(event.message), data: clone(event.message) });
    else if (event.type !== 'thread') this.emit(sessionId, event.type, { data: clone(event.tool) });
  }

  assertCanRun(sessionId: string, text: string) {
    this.entry(sessionId);
    if (!text.trim() || text.length > 16000) throw new Error('Enter a message of at most 16000 characters');
    if (!this.state().provider_connected) throw new Error('Connect your ChatGPT account first');
    if (this.active.size) throw new Error('Wait for the running mobile chat to finish');
  }
  async run(sessionId: string, text: string, clientMessageId?: string, accepted?: () => void) {
    this.assertCanRun(sessionId, text);
    const timing = startMobileTurnTiming(); timing.mark('accepted');
    const controller = new AbortController(); this.active.set(sessionId, controller);
    let stopped = false;
    let eventWrites = Promise.resolve();
    try {
      const message: SessionMessage = { id: this.uuid(), role: 'user', content: text, timestamp: new Date(), sessionId, status: 'sent', ...(clientMessageId ? { clientMessageId } : {}) };
      await this.mutate(() => {
        const entry = this.entry(sessionId), conversation = entry.conversation;
        entry.interrupted = true;
        conversation.messages.push(message); conversation.lastActivity = message.timestamp;
        if (conversation.messages.length === 1 && !conversation.taskId) { conversation.title = text.slice(0, 100); conversation.sessionContext.titleSource = 'first_message'; }
      });
      timing.mark('message_saved');
      this.emit(sessionId, 'message_added', { message: clone(message), data: clone(message) });
      this.emit(sessionId, 'active_chats_changed');
      this.emit(sessionId, 'session_title_updated', { title: this.entry(sessionId).conversation.title });
      this.emit(sessionId, 'message_start');
      accepted?.();
      let assistantPublished = false;
      const runner = this.runner({ sessionId, threadId: this.entry(sessionId).threadId, timing, taskId: this.entry(sessionId).conversation.taskId }, event => {
        if (event.type === 'message_added') assistantPublished = true;
        eventWrites = eventWrites.then(() => this.publish(sessionId, event));
        void eventWrites.catch(() => {});
        return eventWrites;
      });
      const output = await runner.run(text, controller.signal);
      await eventWrites;
      if (controller.signal.aborted) throw new Error('Stopped');
      if (!assistantPublished && typeof output === 'string' && output) {
        await this.publish(sessionId, { type: 'message_added', message: {
          id: this.uuid(), role: 'assistant', content: output, timestamp: new Date(), sessionId, messageType: 'message', finalized: true,
        } });
      }
      await this.mutate(() => { this.entry(sessionId).interrupted = false; });
      this.emit(sessionId, 'message_stream_end');
      this.emit(sessionId, 'session_finalized');
      timing.mark('complete');
    } catch (error) {
      await eventWrites.catch(() => {});
      stopped = controller.signal.aborted;
      timing.mark(stopped ? 'stopped' : 'error');
      if (!stopped) this.emit(sessionId, 'provider_error', { message: error instanceof Error ? error.message : 'Mobile provider failed' });
      this.emit(sessionId, 'session_stop', { reason: stopped ? 'user' : 'error' });
      throw error;
    } finally { this.active.delete(sessionId); this.emit(sessionId, 'active_chats_changed'); }
  }
  stop(sessionId: string) { this.entry(sessionId); this.active.get(sessionId)?.abort(); }
}
