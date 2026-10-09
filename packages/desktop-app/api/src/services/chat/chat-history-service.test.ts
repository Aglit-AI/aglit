/// <reference types="jest" />
/** @jest-environment node */

import 'reflect-metadata';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ReadableStream, TransformStream } from 'stream/web';
import { MessageChannel, MessagePort } from 'worker_threads';
import { deserialize, serialize } from 'node:v8';

const testGlobals = globalThis as any;
testGlobals.ReadableStream ??= ReadableStream;
testGlobals.TransformStream ??= TransformStream;
testGlobals.MessageChannel ??= MessageChannel;
testGlobals.MessagePort ??= MessagePort;
testGlobals.structuredClone ??= (value: unknown) => deserialize(serialize(value));

const createService = async (
  tmpRoot: string,
  liveStreamControllerOverride?: {
    getStreamState?: (agentId: string, sessionId: string) => any;
    getStreamStateAsync?: (agentId: string, sessionId: string) => Promise<any>;
  },
  taskServiceOverride?: {
    syncChatSessionTaskMetadata?: jest.Mock;
    applyChatSessionTaskLifecycleEvent?: jest.Mock;
  },
  storageOverride?: Record<string, unknown>,
  messageRuntimeOnly = false
) => {
  jest.resetModules();
  if (messageRuntimeOnly) {
    jest.doMock('./chat-orchestrator-service', () => ({
      emitEventToSession: jest.fn(), isSessionActive: () => false, wasSessionFinalized: () => false,
    }));
    jest.doMock('../agent/paused-tool-service', () => ({ PausedToolService: class PausedToolService {} }));
    jest.doMock('../task/task-service', () => ({ TaskService: class TaskService {} }));
    jest.doMock('../remote/remote-access-service', () => ({ getManagedRemoteAccessDeviceOverrides: () => ({}) }));
  }
  // Avoid pulling in the full default agent configuration stack (which drags in undici/web APIs).
  jest.doMock('../agent/default-agent-service', () => ({
    DefaultAgentService: {
      getAgentById: () => null,
      getAllAgents: () => [],
    },
  }));
  // Avoid importing WarmSessionManager's dependency graph (container service, undici, etc.).
  jest.doMock('../core/warm-session-manager', () => ({
    WarmSessionManager: class WarmSessionManager {},
  }));
  const { ChatHistoryService } = await import('./chat-history-service');
  const storageManager = {
    userDataPath: tmpRoot,
    getFullFilePath(parts: string[]) {
      return path.join(tmpRoot, ...parts);
    },
    get: async () => null,
    put: async () => undefined,
    list: async () => [],
    ...storageOverride,
  } as any;
  const liveStreamController =
    liveStreamControllerOverride ??
    ({ getStreamState: () => ({}), getStreamStateAsync: async () => ({}) } as any);
  const pausedToolService = {
    getSessionPausedAction: () => null,
    getSessionPendingApprovals: () => [],
  } as any;
  const taskService = {
    syncChatSessionTaskMetadata: jest.fn().mockResolvedValue(null),
    applyChatSessionTaskLifecycleEvent: jest.fn().mockResolvedValue(null),
    getTask: jest.fn().mockResolvedValue(null),
    ...taskServiceOverride,
  } as any;
  return new ChatHistoryService(
    storageManager,
    liveStreamController,
    pausedToolService,
    taskService as any
  );
};

describe('ChatHistoryService', () => {
  afterEach(() => {
    jest.dontMock('./chat-orchestrator-service');
    jest.dontMock('../agent/paused-tool-service');
    jest.dontMock('../task/task-service');
    jest.dontMock('../remote/remote-access-service');
  });
  it('discovers an old indexed stand-up outside the recent window and preserves owner isolation', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-indexed-history-'));
    try {
      const owner = 'manager-test';
      jest.doMock('./chat-orchestrator-service', () => ({
        emitEventToSession: jest.fn(),
        isSessionActive: () => false,
        wasSessionFinalized: () => false,
      }));
      jest.doMock('../provider/codex-native-invocation', () => ({}));
      const parent = path.join(tmpRoot, 'agents', owner, 'sessions');
      const { ensureCanonicalStandupChat } = await import('./canonical-standup-chat');
      const { appendSessionTimelineEntry } = await import('./session-timeline-log');
      const standup = await ensureCanonicalStandupChat({
        taskId: 'standup-task',
        deviceId: 'device-a',
        agentId: owner,
        title: 'Team Stand-up',
        resolveSessionPath: id => path.join(parent, id),
      });
      fs.utimesSync(standup.sessionPath, new Date(0), new Date(0));
      for (let i = 0; i < 110; i++) {
        const sessionPath = path.join(parent, 'recent-' + i);
        fs.mkdirSync(sessionPath);
        fs.writeFileSync(
          path.join(sessionPath, 'session-config.json'),
          JSON.stringify({
            sessionId: 'recent-' + i,
            agentId: owner,
            deviceId: 'device-a',
            taskId: 'recent-task-' + i,
            title: 'Recent task',
          })
        );
        appendSessionTimelineEntry(sessionPath, {
          role: 'user',
          timestamp: new Date().toISOString(),
          content: 'Recent conversation ' + i,
        });
      }
      const service = await createService(tmpRoot);
      const response = await (service as any)._getRecentConversationsImpl({
        agentId: owner,
        limit: 2,
      });
      expect(response.defaultConversations.map((chat: any) => chat.id)).toEqual([
        standup.sessionId,
      ]);
      expect(response.conversations).toHaveLength(2);
      expect(response.conversations.map((chat: any) => chat.id)).not.toContain(standup.sessionId);
      expect(response.hasMore).toBe(true);
      expect(response.totalCount).toBe(100);
      expect(response.defaultConversations[0].messages).toEqual([]);
      expect(response.defaultConversations[0].toolExecutions).toEqual([]);
      const denied = await (service as any)._getRecentConversationsImpl({
        agentId: 'another-agent',
        limit: 2,
      });
      expect(denied.defaultConversations).toEqual([]);
      expect(denied.conversations).toEqual([]);
    } finally {
      jest.dontMock('./chat-orchestrator-service');
      jest.dontMock('../provider/codex-native-invocation');
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  }, 20_000); // Cold service compilation on the VM can exceed Jest's five-second default.
  it('serves a persisted recent-chat snapshot immediately after service restart', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-chat-history-'));
    const persistedResponse = {
      conversations: [
        {
          id: 'persisted-recent-session',
          agentId: 'aglit-agle-agent',
          agentName: 'Agle',
          sessionPath: path.join(tmpRoot, 'agents', 'aglit-agle-agent', 'sessions', 'persisted'),
          startTime: '2026-08-02T08:00:00.000Z',
          lastActivity: '2026-08-02T08:01:00.000Z',
          title: 'Persisted recent chat',
          messages: [],
          toolExecutions: [],
          sessionContext: {},
        },
      ],
      totalCount: 1,
      hasMore: false,
      scannedPaths: [],
      lastScanTime: '2026-08-02T08:01:00.000Z',
    };
    const service = await createService(tmpRoot, undefined, undefined, {
      get: jest.fn().mockResolvedValue({
        response: persistedResponse,
        timestamp: Date.now(),
        elapsedMs: 20_000,
      }),
      put: jest.fn().mockResolvedValue(undefined),
    });
    const refreshSpy = jest
      .spyOn(service as any, '_getRecentConversationsImpl')
      .mockResolvedValue({ ...persistedResponse, conversations: [] });
    let resolvePreviewRefresh!: () => void;
    const previewRefreshBlocker = new Promise<void>(resolve => {
      resolvePreviewRefresh = resolve;
    });
    const previewRefreshSpy = jest
      .spyOn(service as any, 'refreshCachedRecentPreviewFrames')
      .mockReturnValue(previewRefreshBlocker);

    const result = await Promise.race([
      service.getRecentConversations({ limit: 20 }),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('cached recents waited for preview refresh')), 100)
      ),
    ]);
    resolvePreviewRefresh();

    expect(result.conversations[0]?.title).toBe('Persisted recent chat');
    expect((result.conversations[0] as any).lastActivity).toBeInstanceOf(Date);
    expect(refreshSpy).toHaveBeenCalledTimes(1);
    expect(previewRefreshSpy).toHaveBeenCalledTimes(1);
  });

  it('coalesces concurrent identical recent-conversation scans', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-chat-history-'));
    const service = await createService(tmpRoot);
    let resolveScan!: (value: any) => void;
    const scanResult = new Promise(resolve => {
      resolveScan = resolve;
    });
    const scanSpy = jest
      .spyOn(service as any, '_getRecentConversationsImpl')
      .mockReturnValue(scanResult);

    const first = service.getRecentConversations({ agentId: 'root-agent', limit: 20 });
    const second = service.getRecentConversations({ agentId: 'root-agent', limit: 20 });
    await new Promise(resolve => setImmediate(resolve));
    expect(scanSpy).toHaveBeenCalledTimes(1);

    const response = {
      conversations: [],
      totalCount: 0,
      hasMore: false,
      scannedPaths: [],
      lastScanTime: new Date(),
    };
    resolveScan(response);

    await expect(first).resolves.toBe(response);
    await expect(second).resolves.toBe(response);
    expect(scanSpy).toHaveBeenCalledTimes(1);
  });

  it('does not persist oversized recent-conversation queries', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-chat-history-'));
    const put = jest.fn().mockResolvedValue(undefined);
    const service = await createService(tmpRoot, undefined, undefined, { put });
    const response = {
      conversations: [{ id: 'large-query' }],
      totalCount: 1,
      hasMore: false,
      scannedPaths: [],
      lastScanTime: new Date(),
    };
    jest.spyOn(service as any, '_getRecentConversationsImpl').mockResolvedValue(response);

    await expect(service.getRecentConversations({ limit: 1_000 })).resolves.toBe(response);
    await new Promise(resolve => setImmediate(resolve));

    expect(put).not.toHaveBeenCalled();
  });

  const toExpectedHostFilePreviewUri = (_agentId: string, sessionId: string, filePath: string) =>
    `/session-assets/sessions/${encodeURIComponent(sessionId)}/host-file?path=${encodeURIComponent(
      filePath
    )}`;

  it('restores a canonical session by session id without requiring an agent id', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-chat-history-'));
    const agentId = 'aglit-agle-agent';
    const sessionId = 'canonical-session-restore';
    const sessionPath = path.join(tmpRoot, 'sessions', sessionId);

    fs.mkdirSync(sessionPath, { recursive: true });
    fs.writeFileSync(
      path.join(sessionPath, 'agents.md'),
      '- **Agent Name**: Aglit Agent\n',
      'utf-8'
    );
    fs.writeFileSync(
      path.join(sessionPath, 'session-config.json'),
      JSON.stringify(
        {
          agentId,
          providerSettings: { chatProvider: 'codex', chatModel: 'test' },
        },
        null,
        2
      ),
      'utf-8'
    );

    const { ensureSessionTimeline, appendSessionTimelineEntry } =
      await import('./session-timeline-log');
    ensureSessionTimeline(sessionPath);
    appendSessionTimelineEntry(sessionPath, {
      role: 'user',
      content: 'Why did this not answer?',
      timestamp: '2026-06-08T16:00:00.000Z',
    });
    appendSessionTimelineEntry(sessionPath, {
      role: 'assistant',
      content: 'It should restore by session id.',
      timestamp: '2026-06-08T16:00:01.000Z',
      metadata: { messageType: 'message' },
    });

    const service = await createService(tmpRoot);

    const bySessionIdOnly = await service.getConversationById(sessionId);
    const byWrongAgentHint = await service.getConversationById(sessionId, 'root-agent');
    const staleAgentPath = path.join(tmpRoot, 'agents', 'aglit-mike-agent', 'sessions', sessionId);
    fs.mkdirSync(staleAgentPath, { recursive: true });
    fs.writeFileSync(
      path.join(staleAgentPath, 'session-config.json'),
      JSON.stringify({
        createdAt: '2026-06-08T16:00:02.000Z',
      })
    );
    const byStaleAgentDirectory = await service.getConversationById(sessionId, 'aglit-mike-agent');

    for (const conversation of [bySessionIdOnly, byWrongAgentHint, byStaleAgentDirectory]) {
      expect(conversation).not.toBeNull();
      expect(conversation?.agentId).toBe(agentId);
      expect(conversation?.messages.map(message => message.content)).toEqual([
        'Why did this not answer?',
        'It should restore by session id.',
      ]);
    }
  });

  it('hydrates an initialized hidden session by exact id before its first user message', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-chat-history-'));
    const agentId = 'aglit-agle-agent';
    const sessionId = 'canonical-initialized-hidden-session';
    const sessionPath = path.join(tmpRoot, 'sessions', sessionId);

    fs.mkdirSync(sessionPath, { recursive: true });
    fs.writeFileSync(
      path.join(sessionPath, 'session-config.json'),
      JSON.stringify(
        {
          agentId,
          providerSettings: { chatProvider: 'codex', chatModel: 'test' },
          createdAt: '2026-08-30T15:30:00.000Z',
          updatedAt: '2026-08-30T15:30:00.000Z',
          hiddenUntilUserMessage: true,
          userInitiated: true,
        },
        null,
        2
      ),
      'utf-8'
    );

    const { ensureSessionTimeline } = await import('./session-timeline-log');
    ensureSessionTimeline(sessionPath);

    const service = await createService(tmpRoot);
    const conversation = await service.getConversationById(sessionId, agentId);
    const recents = await service.getRecentConversations({ agentId, limit: 10 });

    expect(conversation).not.toBeNull();
    expect(conversation?.id).toBe(sessionId);
    expect(conversation?.agentId).toBe(agentId);
    expect(conversation?.messages).toEqual([]);
    expect(conversation?.toolExecutions).toEqual([]);
    expect(conversation?.sessionContext?.hiddenUntilUserMessage).toBe(true);
    expect(recents.conversations.map(item => item.id)).not.toContain(sessionId);
  });

  it('prefers the requested agent session over a canonical mirror', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-chat-history-'));
    const agentId = 'aglit-agle-agent';
    const sessionId = 'agent-session-over-canonical-mirror';
    const canonicalPath = path.join(tmpRoot, 'sessions', sessionId);
    const agentPath = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId);

    for (const sessionPath of [canonicalPath, agentPath]) {
      fs.mkdirSync(sessionPath, { recursive: true });
      fs.writeFileSync(
        path.join(sessionPath, 'session-config.json'),
        JSON.stringify({ agentId, providerSettings: { chatProvider: 'codex' } }),
        'utf-8'
      );
    }

    const { ensureSessionTimeline, appendSessionTimelineEntry } =
      await import('./session-timeline-log');
    ensureSessionTimeline(canonicalPath);
    appendSessionTimelineEntry(canonicalPath, {
      role: 'assistant',
      content: 'Canonical mirror content',
      timestamp: '2026-06-08T16:00:00.000Z',
      metadata: { messageType: 'message' },
    });
    ensureSessionTimeline(agentPath);
    appendSessionTimelineEntry(agentPath, {
      role: 'assistant',
      content: 'Agent-owned content',
      timestamp: '2026-06-08T16:00:01.000Z',
      metadata: { messageType: 'message' },
    });

    const service = await createService(tmpRoot);
    const conversation = await service.getConversationById(sessionId, agentId, {
      includeMessages: true,
      includeToolExecutions: true,
      messageLimit: 20,
      messageOffset: 0,
      toolExecutionLimit: 20,
      toolExecutionOffset: 0,
    });

    expect(conversation?.sessionPath).toBe(agentPath);
    expect(conversation?.messages.map(message => message.content)).toEqual(['Agent-owned content']);
  }, 90_000);

  it('hides legacy synthetic history-replay prompts while preserving real follow-ups', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-chat-history-'));
    const agentId = 'aglit-agle-agent';
    const sessionId = 'legacy-history-replay';
    const sessionPath = path.join(tmpRoot, 'sessions', sessionId);
    fs.mkdirSync(sessionPath, { recursive: true });
    fs.writeFileSync(
      path.join(sessionPath, 'session-config.json'),
      JSON.stringify({ agentId, providerSettings: { chatProvider: 'codex' } }),
      'utf-8'
    );

    const { ensureSessionTimeline, appendSessionTimelineEntry } =
      await import('./session-timeline-log');
    ensureSessionTimeline(sessionPath);
    appendSessionTimelineEntry(sessionPath, {
      role: 'user',
      content: 'Continue the real task.',
      timestamp: '2026-07-15T12:00:00.000Z',
    });
    appendSessionTimelineEntry(sessionPath, {
      role: 'user',
      content: [
        'You are continuing an existing chat triggered via `p1_system_chat`. Use the history below to stay consistent with prior context.',
        '',
        'Conversation history (oldest → newest):',
        'internal transcript',
        '',
        'New follow-up message:',
        'Continue the real task.',
      ].join('\n'),
      timestamp: '2026-07-15T12:00:01.000Z',
    });

    const service = await createService(tmpRoot);
    const conversation = await service.getConversationById(sessionId, agentId, {
      messageLimit: 1,
      messageOffset: 0,
      includeToolExecutions: false,
    });

    expect(conversation?.messages.map(message => message.content)).toEqual([
      'Continue the real task.',
    ]);
    expect(conversation?.sessionContext?.totalMessages).toBe(1);
    expect(conversation?.sessionContext?.hasOlderMessages).toBe(false);
  });

  it('hydrates only the requested newest message and tool windows for large sessions', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-chat-history-'));
    const agentId = 'agent-test';
    const sessionId = 'large-windowed-session';
    const sessionPath = path.join(tmpRoot, 'sessions', sessionId);

    fs.mkdirSync(sessionPath, { recursive: true });
    fs.writeFileSync(
      path.join(sessionPath, 'session-config.json'),
      JSON.stringify(
        { agentId, providerSettings: { chatProvider: 'codex', chatModel: 'test' } },
        null,
        2
      ),
      'utf-8'
    );

    const { ensureSessionTimeline, appendSessionTimelineEntry } =
      await import('./session-timeline-log');
    ensureSessionTimeline(sessionPath);
    for (let index = 0; index < 240; index += 1) {
      appendSessionTimelineEntry(sessionPath, {
        role: index % 4 === 0 ? 'tool' : index % 2 === 0 ? 'assistant' : 'user',
        content: `entry-${index}`,
        timestamp: new Date(1780000000000 + index).toISOString(),
        ...(index % 4 === 0
          ? {
              tool_name: 'p1_terminal',
              // Model the pending/completed timeline pair emitted for one execution.
              tool_use_id: `tool-${Math.floor(index / 8) * 8}`,
              arguments: { action: 'view' },
              metadata: { displayName: 'Terminal' },
            }
          : {}),
      } as any);
    }

    const service = await createService(tmpRoot);
    const nodeFs = require('fs') as typeof import('fs');
    const originalReadFileSync = nodeFs.readFileSync;
    const timelineChunkReads: string[] = [];
    nodeFs.readFileSync = ((filePath: fs.PathOrFileDescriptor, ...args: any[]) => {
      const normalizedPath = typeof filePath === 'string' ? filePath : String(filePath);
      if (normalizedPath.includes(`${path.sep}timeline${path.sep}chunk-`)) {
        timelineChunkReads.push(normalizedPath);
      }
      return originalReadFileSync.call(nodeFs, filePath as any, ...args);
    }) as typeof nodeFs.readFileSync;
    try {
      const conversation = await service.getConversationById(sessionId, agentId, {
        includeMessages: true,
        includeToolExecutions: true,
        includeFullToolData: false,
        messageLimit: 20,
        messageOffset: 0,
        toolExecutionLimit: 10,
        toolExecutionOffset: 0,
      });

      expect(conversation).not.toBeNull();
      expect(conversation?.messages).toHaveLength(21);
      expect(conversation?.messages[0]?.content).toBe('entry-1');
      expect(conversation?.messages.at(-1)?.content).toBe('entry-239');
      expect(conversation?.toolExecutions).toHaveLength(10);
      expect(conversation?.sessionContext?.hasOlderMessages).toBe(true);
      expect(conversation?.sessionContext?.hasOlderToolExecutions).toBe(true);
      expect(conversation?.sessionContext?.nextMessageOffset).toBe(20);
      expect(conversation?.sessionContext?.totalMessages).toBe(21);
      expect(conversation?.sessionContext?.nextToolExecutionOffset).toBe(10);
      expect(timelineChunkReads.length).toBeLessThanOrEqual(6);

      const olderToolPage = await service.getConversationById(sessionId, agentId, {
        includeMessages: false,
        includeToolExecutions: true,
        includeFullToolData: false,
        toolExecutionLimit: 10,
        toolExecutionOffset: 10,
      });
      expect(olderToolPage?.toolExecutions).toHaveLength(10);
      expect(olderToolPage?.toolExecutions.map(execution => execution.id)).toEqual([
        'tool-80',
        'tool-88',
        'tool-96',
        'tool-104',
        'tool-112',
        'tool-120',
        'tool-128',
        'tool-136',
        'tool-144',
        'tool-152',
      ]);

      await service.getConversationById(sessionId, agentId, {
        includeMessages: true,
        includeToolExecutions: true,
        includeFullToolData: false,
      });
      expect((service as any).conversationCache.size).toBe(0);

      await service.getConversationById(sessionId, agentId, {
        includeMessages: false,
        includeToolExecutions: false,
        includeFullToolData: false,
      });
      expect((service as any).conversationCache.size).toBe(1);
    } finally {
      nodeFs.readFileSync = originalReadFileSync;
    }
  }, 90_000);

  it('adds one role-indexed user anchor to an assistant-only initial tail', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-chat-history-'));
    const agentId = 'agent-test';
    const sessionId = 'assistant-heavy-windowed-session';
    const sessionPath = path.join(tmpRoot, 'sessions', sessionId);

    fs.mkdirSync(sessionPath, { recursive: true });
    fs.writeFileSync(
      path.join(sessionPath, 'session-config.json'),
      JSON.stringify({ agentId, providerSettings: { chatProvider: 'codex' } }),
      'utf-8'
    );

    const { ensureSessionTimeline, appendSessionTimelineEntry } =
      await import('./session-timeline-log');
    ensureSessionTimeline(sessionPath);
    appendSessionTimelineEntry(sessionPath, {
      role: 'user',
      content: 'Keep this user request visible.',
      timestamp: new Date(1780000000000).toISOString(),
    });
    for (let index = 1; index <= 200; index += 1) {
      appendSessionTimelineEntry(sessionPath, {
        role: 'assistant',
        content: `recovery-update-${index}`,
        timestamp: new Date(1780000000000 + index).toISOString(),
      });
    }

    const service = await createService(tmpRoot);
    const nodeFs = require('fs') as typeof import('fs');
    const originalReadFileSync = nodeFs.readFileSync;
    const timelineChunkReads: string[] = [];
    nodeFs.readFileSync = ((filePath: fs.PathOrFileDescriptor, ...args: any[]) => {
      const normalizedPath = typeof filePath === 'string' ? filePath : String(filePath);
      if (normalizedPath.includes(`${path.sep}timeline${path.sep}chunk-`)) {
        timelineChunkReads.push(normalizedPath);
      }
      return originalReadFileSync.call(nodeFs, filePath as any, ...args);
    }) as typeof nodeFs.readFileSync;

    try {
      const conversation = await service.getConversationById(sessionId, agentId, {
        includeMessages: true,
        includeToolExecutions: false,
        messageLimit: 20,
        messageOffset: 0,
      });

      expect(conversation?.messages).toHaveLength(1);
      expect(conversation?.messages[0]?.role).toBe('user');
      expect(conversation?.messages[0]?.content).toBe('Keep this user request visible.');
      expect(
        conversation?.messages.some(message =>
          String(message.content).startsWith('recovery-update-')
        )
      ).toBe(false);
      expect(conversation?.sessionContext?.loadedMessageCount).toBe(1);
      expect(conversation?.sessionContext?.nextMessageOffset).toBe(1);
      expect(conversation?.sessionContext?.hasOlderMessages).toBe(false);
      expect(timelineChunkReads.length).toBeLessThanOrEqual(3);
    } finally {
      nodeFs.readFileSync = originalReadFileSync;
    }
  }, 30_000);

  it('recovers provider metadata from a bounded timeline prefix and persists it', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-chat-history-'));
    const agentId = 'agent-test';
    const sessionId = 'legacy-provider-prefix-session';
    const sessionPath = path.join(tmpRoot, 'sessions', sessionId);

    fs.mkdirSync(sessionPath, { recursive: true });
    fs.writeFileSync(
      path.join(sessionPath, 'session-config.json'),
      JSON.stringify({ agentId }),
      'utf-8'
    );

    const { ensureSessionTimeline, appendSessionTimelineEntry } =
      await import('./session-timeline-log');
    ensureSessionTimeline(sessionPath);
    appendSessionTimelineEntry(sessionPath, {
      role: 'assistant',
      content: 'hello',
      timestamp: new Date(1780000000000).toISOString(),
      metadata: { provider: 'codex', model: 'test-model', messageType: 'message' },
    } as any);
    for (let index = 1; index < 200; index += 1) {
      appendSessionTimelineEntry(sessionPath, {
        role: 'tool',
        content: `tool-${index}`,
        timestamp: new Date(1780000000000 + index).toISOString(),
        tool_name: 'p1_terminal',
        tool_use_id: `tool-${index}`,
      } as any);
    }

    const service = await createService(tmpRoot);
    const conversation = await service.getConversationById(sessionId, agentId, {
      includeMessages: true,
      includeToolExecutions: false,
      messageLimit: 5,
    });

    expect(conversation?.sessionContext?.providerSettings?.chatProvider).toBe('codex');
    expect(conversation?.sessionContext?.providerSettings?.chatModel).toBe('test-model');
    const persisted = JSON.parse(
      fs.readFileSync(path.join(sessionPath, 'session-config.json'), 'utf-8')
    ) as { providerSettings?: { chatProvider?: string; chatModel?: string } };
    expect(persisted.providerSettings?.chatProvider).toBe('codex');
    expect(persisted.providerSettings?.chatModel).toBe('test-model');
  }, 30_000);

  it('treats PENDING_EXECUTION tool log entries as executing (not completed)', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-chat-history-'));
    const agentId = 'agent-test';
    const sessionId = 'session-test';
    const sessionPath = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId);

    fs.mkdirSync(sessionPath, { recursive: true });

    // Ensure agent name resolution is deterministic and does not hit StorageManager.get('agents', 'list').
    fs.writeFileSync(sessionPath + '/agents.md', '- **Agent Name**: Test Agent\n', 'utf-8');

    // Minimal session config so extractLLMInfo doesn't need to scan logs for provider/model.
    fs.writeFileSync(
      path.join(sessionPath, 'session-config.json'),
      JSON.stringify({ providerSettings: { chatProvider: 'codex', chatModel: 'test' } }, null, 2),
      'utf-8'
    );

    const now = new Date('2026-02-09T00:00:00.000Z').toISOString();
    const toolStart = {
      role: 'tool',
      tool_name: 'p1_terminal',
      tool_use_id: 'tool-start',
      content: 'PENDING_EXECUTION',
      arguments: {},
      is_error: false,
      timestamp: now,
      metadata: { provider: 'mcp', isExecuting: true },
    };
    const toolDone = {
      role: 'tool',
      tool_name: 'p1_terminal',
      tool_use_id: 'tool-done',
      content: 'ok',
      arguments: {},
      is_error: false,
      timestamp: now,
      metadata: { provider: 'mcp', isExecuting: false },
    };
    const { ensureSessionTimeline, appendSessionTimelineEntry } =
      await import('./session-timeline-log');
    ensureSessionTimeline(sessionPath);
    appendSessionTimelineEntry(sessionPath, toolStart);
    appendSessionTimelineEntry(sessionPath, toolDone);

    const service = await createService(tmpRoot);
    const conversation = await service.getConversationById(sessionId, agentId);

    expect(conversation).not.toBeNull();
    expect(conversation!.toolExecutions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'tool-start',
          toolExecutionContext: { status: 'executing' },
        }),
        expect.objectContaining({
          id: 'tool-done',
          toolExecutionContext: { status: 'completed' },
        }),
      ])
    );
  });

  it('keeps lightweight recent previews on a bounded timeline tail without pressure', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-chat-history-'));
    const sessionPath = path.join(tmpRoot, 'sessions', 'bounded-lightweight-tail');
    fs.mkdirSync(sessionPath, { recursive: true });
    const { ensureSessionTimeline, appendSessionTimelineEntry } =
      await import('./session-timeline-log');
    ensureSessionTimeline(sessionPath);
    for (let index = 0; index < 500; index += 1) {
      appendSessionTimelineEntry(sessionPath, {
        role: index % 2 === 0 ? 'user' : 'assistant',
        content: `entry-${index}`,
        timestamp: new Date(1780000000000 + index).toISOString(),
      } as any);
    }

    const previousFullScan = process.env.AGLIT_FULL_LIGHTWEIGHT_TIMELINE_SCAN;
    delete process.env.AGLIT_FULL_LIGHTWEIGHT_TIMELINE_SCAN;
    const service = await createService(tmpRoot);
    const fullRead = jest.spyOn(service as any, 'readSessionTimelineEntries');
    try {
      const entries = (service as any).readLightweightTimelineEntries(sessionPath);
      expect(entries).toHaveLength(240);
      expect(entries[0]?.content).toBe('entry-260');
      expect(entries.at(-1)?.content).toBe('entry-499');
      expect(fullRead).not.toHaveBeenCalled();
    } finally {
      if (previousFullScan === undefined) {
        delete process.env.AGLIT_FULL_LIGHTWEIGHT_TIMELINE_SCAN;
      } else {
        process.env.AGLIT_FULL_LIGHTWEIGHT_TIMELINE_SCAN = previousFullScan;
      }
    }
  });

  it('canonicalizes legacy Handshake assistant names to Handy in conversation metadata', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-chat-history-'));
    const agentId = 'handshake-lucas-agent';
    const sessionId = 'session-handy-canonical';
    const sessionPath = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId);

    fs.mkdirSync(sessionPath, { recursive: true });
    fs.writeFileSync(sessionPath + '/agents.md', '- **Agent Name**: Handy (Handshake)\n', 'utf-8');
    fs.writeFileSync(
      path.join(sessionPath, 'session-config.json'),
      JSON.stringify({ providerSettings: { chatProvider: 'codex', chatModel: 'test' } }, null, 2),
      'utf-8'
    );

    const { ensureSessionTimeline, appendSessionTimelineEntry } =
      await import('./session-timeline-log');
    ensureSessionTimeline(sessionPath);
    appendSessionTimelineEntry(sessionPath, {
      role: 'user',
      content: 'Hello',
      timestamp: '2026-03-21T02:00:00.000Z',
    });

    const service = await createService(tmpRoot);
    const conversation = await service.getConversationById(sessionId, agentId);

    expect(conversation).not.toBeNull();
    expect(conversation?.agentName).toBe('Handy');
  });

  it('adds stable message ids, attaches p1_chat subtasks, and keeps child chats in recents', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-chat-history-'));
    const parentAgentId = 'root-agent';
    const childAgentId = 'child-agent';
    const parentSessionId = 'session-parent';
    const childSessionId = 'session-child';
    const parentSessionPath = path.join(tmpRoot, 'sessions', parentSessionId);
    const childSessionPath = path.join(tmpRoot, 'sessions', childSessionId);

    fs.mkdirSync(parentSessionPath, { recursive: true });
    fs.mkdirSync(childSessionPath, { recursive: true });
    fs.writeFileSync(parentSessionPath + '/agents.md', '- **Agent Name**: Root Agent\n', 'utf-8');
    fs.writeFileSync(childSessionPath + '/agents.md', '- **Agent Name**: Child Agent\n', 'utf-8');
    fs.writeFileSync(
      path.join(parentSessionPath, 'session-config.json'),
      JSON.stringify(
        { agentId: parentAgentId, providerSettings: { chatProvider: 'codex', chatModel: 'test' } },
        null,
        2
      ),
      'utf-8'
    );
    fs.writeFileSync(
      path.join(childSessionPath, 'session-config.json'),
      JSON.stringify(
        { agentId: childAgentId, providerSettings: { chatProvider: 'codex', chatModel: 'test' } },
        null,
        2
      ),
      'utf-8'
    );

    const { ensureSessionTimeline, appendSessionTimelineEntry } =
      await import('./session-timeline-log');
    ensureSessionTimeline(parentSessionPath);
    ensureSessionTimeline(childSessionPath);
    appendSessionTimelineEntry(parentSessionPath, {
      role: 'user',
      content: 'Do two things at once.',
      timestamp: '2026-03-21T02:00:00.000Z',
    });
    appendSessionTimelineEntry(parentSessionPath, {
      role: 'assistant',
      content: 'I will delegate one item.',
      timestamp: '2026-03-21T02:00:01.000Z',
      metadata: { messageType: 'thought' },
    });
    appendSessionTimelineEntry(parentSessionPath, {
      role: 'tool',
      tool_name: 'p1_chat',
      tool_use_id: 'delegate-1',
      content: 'Chat request queued.',
      arguments: { action: 'send_message', agent_id: childAgentId, message: 'Research item A' },
      is_error: false,
      timestamp: '2026-03-21T02:00:02.000Z',
      metadata: {
        provider: 'mcp',
        resolvedToolId: 'p1_chat',
        displayName: 'Chat',
        actionLabel: 'Send Message',
        appIcon: 'https://cdn.example.com/chat.png',
        childSessionId,
        childAgentId,
        parentSessionId,
        parentAgentId,
        parentToolExecutionId: 'delegate-1',
      },
    });
    appendSessionTimelineEntry(childSessionPath, {
      role: 'user',
      content: 'Research item A',
      timestamp: '2026-03-21T02:00:02.500Z',
    });
    appendSessionTimelineEntry(childSessionPath, {
      role: 'assistant',
      content: 'Item A result.',
      timestamp: '2026-03-21T02:00:03.000Z',
      metadata: { messageType: 'message' },
    });

    const service = await createService(tmpRoot);
    const conversation = await service.getConversationById(parentSessionId, parentAgentId, {
      includeFullToolData: false,
    });

    expect(conversation).not.toBeNull();
    const assistantMessage = conversation!.messages.find(message => message.role === 'assistant');
    expect(assistantMessage?.id).toBe(`${parentSessionId}:${parentAgentId}:message:2`);
    expect(assistantMessage?.subtasks).toEqual([
      expect.objectContaining({
        parentSessionId,
        parentMessageId: assistantMessage?.id,
        parentToolExecutionId: 'delegate-1',
        childSessionId,
        childAgentId,
        status: 'completed',
        title: 'Research item A',
        toolPresentation: expect.objectContaining({
          resolvedToolId: 'p1_chat',
          displayName: 'Chat',
          actionLabel: 'Send Message',
          appIcon: 'https://cdn.example.com/chat.png',
        }),
      }),
    ]);

    const recent = await service.getRecentConversations({
      includeMessages: true,
      limit: 10,
    });
    expect(recent.conversations.map(item => item.id)).toContain(parentSessionId);
    expect(recent.conversations.map(item => item.id)).toContain(childSessionId);
  }, 30_000);

  it('loads recent conversation agent names from session config and agent snapshot', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-chat-history-'));
    const agentId = 'workspace-agent';
    const sessionId = 'session-agent-snapshot';
    const sessionPath = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId);

    fs.mkdirSync(sessionPath, { recursive: true });
    fs.writeFileSync(
      path.join(sessionPath, 'agent.json'),
      JSON.stringify({ id: agentId, name: 'Workspace Concierge' }, null, 2),
      'utf-8'
    );
    fs.writeFileSync(
      path.join(sessionPath, 'session-config.json'),
      JSON.stringify(
        {
          providerSettings: { chatProvider: 'codex', chatModel: 'test' },
          agentFilePath: path.join(sessionPath, 'agent.json'),
        },
        null,
        2
      ),
      'utf-8'
    );

    const { ensureSessionTimeline, appendSessionTimelineEntry } =
      await import('./session-timeline-log');
    ensureSessionTimeline(sessionPath);
    appendSessionTimelineEntry(sessionPath, {
      role: 'user',
      content: 'Hello',
      timestamp: '2026-03-21T02:00:00.000Z',
    });

    const service = await createService(tmpRoot);
    const result = await service.getRecentConversations({ agentId, limit: 10 });

    expect(result.conversations).toHaveLength(1);
    expect(result.conversations[0]?.agentName).toBe('Workspace Concierge');
  });

  it('reports real message counts in lightweight recent summaries', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-chat-history-'));
    const agentId = 'workspace-agent';
    const sessionId = 'session-lightweight-message-count';
    const sessionPath = path.join(tmpRoot, 'sessions', sessionId);

    fs.mkdirSync(sessionPath, { recursive: true });
    fs.writeFileSync(
      path.join(sessionPath, 'session-config.json'),
      JSON.stringify(
        {
          agentId,
          providerSettings: { chatProvider: 'codex', chatModel: 'test' },
        },
        null,
        2
      ),
      'utf-8'
    );

    const { ensureSessionTimeline, appendSessionTimelineEntry } =
      await import('./session-timeline-log');
    ensureSessionTimeline(sessionPath);
    appendSessionTimelineEntry(sessionPath, {
      role: 'user',
      content: 'First request',
      timestamp: '2026-03-21T02:00:00.000Z',
    });
    appendSessionTimelineEntry(sessionPath, {
      role: 'assistant',
      content: 'First response',
      timestamp: '2026-03-21T02:00:01.000Z',
      metadata: { messageType: 'message' },
    });
    appendSessionTimelineEntry(sessionPath, {
      role: 'user',
      content: 'Follow-up request',
      timestamp: '2026-03-21T02:00:02.000Z',
    });
    appendSessionTimelineEntry(sessionPath, {
      role: 'assistant',
      content: 'Follow-up response',
      timestamp: '2026-03-21T02:00:03.000Z',
      metadata: { messageType: 'thought' },
    });

    const service = await createService(tmpRoot);
    const result = await service.getRecentConversations({ agentId, limit: 10 });

    expect(result.conversations).toHaveLength(1);
    expect((result.conversations[0] as any)?.messageCount).toBe(4);
  });

  it('uses a hidden task title instead of a session id for recent chats', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-chat-history-'));
    const agentId = 'workspace-agent';
    const sessionId = '34cf1652-59b9-4a81-9205-131c6ded828b';
    const sessionPath = path.join(tmpRoot, 'sessions', sessionId);

    fs.mkdirSync(sessionPath, { recursive: true });
    fs.writeFileSync(
      path.join(sessionPath, 'session-config.json'),
      JSON.stringify(
        {
          agentId,
          providerSettings: { chatProvider: 'codex', chatModel: 'test' },
          taskId: 'task-create-rl-prd',
          ticketId: 'TASK-42',
        },
        null,
        2
      ),
      'utf-8'
    );

    const { ensureSessionTimeline, appendSessionTimelineEntry } =
      await import('./session-timeline-log');
    ensureSessionTimeline(sessionPath);
    appendSessionTimelineEntry(sessionPath, {
      role: 'user',
      content: 'Task title: Create RL Environment PRD\n\nYou are being invoked via p1_task.',
      timestamp: '2026-03-21T02:00:00.000Z',
      metadata: {  },
    } as any);
    appendSessionTimelineEntry(sessionPath, {
      role: 'assistant',
      content: 'I will draft the PRD next.',
      timestamp: '2026-03-21T02:00:01.000Z',
      metadata: { messageType: 'message' },
    });
    appendSessionTimelineEntry(sessionPath, {
      role: 'user',
      content: 'Looks good, continue.',
      timestamp: '2026-03-21T02:00:02.000Z',
    });

    const service = await createService(tmpRoot);
    const result = await service.getRecentConversations({ agentId, limit: 10 });

    expect(result.conversations).toHaveLength(1);
    expect(result.conversations[0]?.title).toBe('TASK-42: Create RL Environment PRD');
    expect(result.conversations[0]?.title).not.toMatch(/Session /);
  });

  it('includes a new task chat before it receives a visible user follow-up', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-chat-history-'));
    const agentId = 'workspace-agent';
    const sessionId = '9d79b999-a6ce-4bd1-b92d-efab64c111c2';
    const sessionPath = path.join(tmpRoot, 'sessions', sessionId);

    fs.mkdirSync(sessionPath, { recursive: true });
    fs.writeFileSync(
      path.join(sessionPath, 'session-config.json'),
      JSON.stringify(
        {
          agentId,
          providerSettings: { chatProvider: 'codex', chatModel: 'test' },
          taskId: 'task-create-validator',
          ticketId: 'TASK-43',
        },
        null,
        2
      ),
      'utf-8'
    );

    const { ensureSessionTimeline, appendSessionTimelineEntry } =
      await import('./session-timeline-log');
    ensureSessionTimeline(sessionPath);
    appendSessionTimelineEntry(sessionPath, {
      role: 'user',
      content: 'Task title: Create Validator\n\nYou are being invoked via p1_task.',
      timestamp: '2026-03-21T02:00:00.000Z',
      metadata: {  },
    } as any);
    appendSessionTimelineEntry(sessionPath, {
      role: 'assistant',
      content: 'I am implementing the validator.',
      timestamp: '2026-03-21T02:00:01.000Z',
      metadata: { messageType: 'message' },
    });

    const service = await createService(tmpRoot);
    const result = await service.getRecentConversations({ agentId, limit: 10 });

    expect(result.conversations).toHaveLength(1);
    expect(result.conversations[0]?.title).toBe('TASK-43: Create Validator');
  });

  it('projects a sanitized hidden task launch as a visible user message', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-chat-history-'));
    const agentId = 'workspace-agent';
    const sessionId = 'agle-1863-mini-chat';
    const sessionPath = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId);

    fs.mkdirSync(sessionPath, { recursive: true });
    fs.writeFileSync(
      path.join(sessionPath, 'session-config.json'),
      JSON.stringify(
        {
          agentId,
          providerSettings: { chatProvider: 'codex', chatModel: 'test' },
          taskId: 'AGLE-1863',
        },
        null,
        2
      ),
      'utf-8'
    );

    const { ensureSessionTimeline, appendSessionTimelineEntry } =
      await import('./session-timeline-log');
    ensureSessionTimeline(sessionPath);
    appendSessionTimelineEntry(sessionPath, {
      role: 'user',
      content: [
        'Show the original user request in mini chat.',
        '',
        'Task title: AGLE-1863 Mini chat user message',
        'You are being invoked via p1_task.',
        'Please complete this task end to end, verify the result whenever possible, and include proof such as screenshots, file paths, or URLs in the final response.',
      ].join('\n'),
      timestamp: '2026-03-21T02:00:00.000Z',
      metadata: {  },
    } as any);
    appendSessionTimelineEntry(sessionPath, {
      role: 'assistant',
      content: 'Working on the mini chat user bubble.',
      timestamp: '2026-03-21T02:00:01.000Z',
      metadata: { messageType: 'message' },
    });
    appendSessionTimelineEntry(sessionPath, {
      role: 'user',
      content: 'UI: Focus app selected from stream picker',
      timestamp: '2026-03-21T02:00:02.000Z',
      metadata: {  },
    } as any);

    const service = await createService(tmpRoot);
    const conversation = await service.getConversationById(sessionId, agentId, {
      includeMessages: true,
      includeToolExecutions: false,
      messageLimit: 40,
      messageOffset: 0,
    });

    const userMessages = conversation?.messages?.filter(message => message.role === 'user') ?? [];
    expect(userMessages).toHaveLength(1);
    expect(userMessages[0]?.hidden).not.toBe(true);
    expect(userMessages[0]?.content).toContain('AGLE-1863 Mini chat user message');
    expect(userMessages[0]?.content).toContain('Show the original user request in mini chat.');
    expect(userMessages[0]?.content).not.toMatch(/You are being invoked/i);
    expect(conversation?.messages?.some(message => message.role === 'assistant')).toBe(true);
  });

  it('keeps a long paused task discoverable after its original request leaves the recent tail', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-chat-history-'));
    const agentId = 'agent-test';
    const sessionId = 'long-paused-task';
    const sessionPath = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId);
    fs.mkdirSync(sessionPath, { recursive: true });
    fs.writeFileSync(
      path.join(sessionPath, 'session-config.json'),
      JSON.stringify({
        agentId,
        hiddenUntilUserMessage: true,
        awaitingUserMessage: true,
        terminalReason: 'cancelled',
      })
    );
    const { ensureSessionTimeline, appendSessionTimelineEntry } =
      await import('./session-timeline-log');
    ensureSessionTimeline(sessionPath);
    appendSessionTimelineEntry(sessionPath, {
      role: 'user',
      content: 'Fix desktop stream flicker',
      timestamp: '2026-09-07T12:00:00.000Z',
      metadata: {
        source: 'p1_chat',
        sourceDetail: 'background_task_execution',
      },
    });
    for (let i = 0; i < 300; i += 1) {
      appendSessionTimelineEntry(sessionPath, {
        role: 'tool',
        content: 'Internal bookkeeping',
        timestamp: '2026-09-07T12:01:00.000Z',
        metadata: {  },
      });
    }
    const service = await createService(tmpRoot);
    const result = await service.getRecentConversations({ agentId, limit: 10 });
    const conversation = result.conversations.find(item => item.id === sessionId);
    expect(
      (conversation?.sessionContext as { firstUserMessage?: string } | undefined)?.firstUserMessage
    ).toBe('Fix desktop stream flicker');
    expect(conversation?.sessionContext?.hiddenUntilUserMessage).not.toBe(true);
    expect(conversation?.sessionContext?.awaitingUserMessage).toBe(true);
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('shows the plain original background task request after paging back without exposing recovery input', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-chat-history-'));
    const agentId = 'workspace-agent';
    const sessionId = 'task-original-request';
    const sessionPath = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId);
    fs.mkdirSync(sessionPath, { recursive: true });
    fs.writeFileSync(path.join(sessionPath, 'session-config.json'), JSON.stringify({ agentId }));
    const { ensureSessionTimeline, appendSessionTimelineEntry } =
      await import('./session-timeline-log');
    ensureSessionTimeline(sessionPath);
    const original =
      'Preserve active chats during deployment\n\nRecover interrupted work in its original conversation.';
    appendSessionTimelineEntry(sessionPath, {
      role: 'user',
      content: original,
      timestamp: '2026-09-10T23:19:01.993Z',
      metadata: {
        source: 'p1_chat',
        sourceDetail: 'background_task_execution',
      },
    });
    appendSessionTimelineEntry(sessionPath, {
      role: 'user',
      content: 'Internal recovery details',
      timestamp: '2026-09-10T23:19:02.000Z',
      metadata: {
        source: 'p1_chat',
        sourceDetail: 'background_task_execution',
      },
    });
    appendSessionTimelineEntry(sessionPath, {
      role: 'assistant',
      content: 'Investigating continuity.',
      timestamp: '2026-09-10T23:19:03.000Z',
      metadata: { messageType: 'message' },
    });
    const service = await createService(tmpRoot);
    const newest = await service.getConversationById(sessionId, agentId, {
      includeMessages: true,
      includeToolExecutions: false,
      messageLimit: 1,
      messageOffset: 0,
    });
    expect(newest?.sessionContext?.hasOlderMessages).toBe(true);
    const older = await service.getConversationById(sessionId, agentId, {
      includeMessages: true,
      includeToolExecutions: false,
      messageLimit: 1,
      messageOffset: 1,
    });
    expect(older?.messages).toHaveLength(1);
    expect(older?.messages[0]).toMatchObject({ role: 'user', content: original, hidden: false });
    expect(older?.sessionContext?.hasOlderMessages).toBe(false);
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('persists invited participant emails on a chat session', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-chat-history-'));
    const agentId = 'workspace-agent';
    const sessionId = 'session-invite-participants';
    const sessionPath = path.join(tmpRoot, 'sessions', sessionId);

    fs.mkdirSync(sessionPath, { recursive: true });
    fs.writeFileSync(
      path.join(sessionPath, 'session-config.json'),
      JSON.stringify(
        {
          agentId,
          providerSettings: { chatProvider: 'codex', chatModel: 'test' },
        },
        null,
        2
      ),
      'utf-8'
    );
    const { ensureSessionTimeline, appendSessionTimelineEntry } =
      await import('./session-timeline-log');
    ensureSessionTimeline(sessionPath);
    appendSessionTimelineEntry(sessionPath, {
      role: 'user',
      content: 'Hello teammates',
      timestamp: '2026-03-21T02:00:00.000Z',
    });
    appendSessionTimelineEntry(sessionPath, {
      role: 'assistant',
      content: 'Ready when you are.',
      timestamp: '2026-03-21T02:00:01.000Z',
      metadata: { messageType: 'message' },
    });

    const service = await createService(tmpRoot);
    expect(typeof service.addSessionParticipantEmail).toBe('function');
    const emails = await service.addSessionParticipantEmail(
      agentId,
      sessionId,
      'teammate@aglit.ai'
    );
    const written = JSON.parse(
      fs.readFileSync(path.join(sessionPath, 'session-config.json'), 'utf-8')
    ) as { participantEmails?: unknown };
    expect({ emails, written: written.participantEmails }).toEqual({
      emails: ['teammate@aglit.ai'],
      written: ['teammate@aglit.ai'],
    });

    const recent = await service.getRecentConversations({ agentId, limit: 10 });
    expect(recent.conversations[0]?.sessionContext?.participantEmails).toEqual([
      'teammate@aglit.ai',
    ]);
  });

  it('surfaces completed hidden respond_to_user output without a legacy provider postscript', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-chat-history-'));
    const agentId = 'workspace-agent';
    const sessionId = 'session-hidden-respond-to-user';
    const sessionPath = path.join(tmpRoot, 'sessions', sessionId);

    fs.mkdirSync(sessionPath, { recursive: true });
    fs.writeFileSync(
      path.join(sessionPath, 'session-config.json'),
      JSON.stringify(
        {
          agentId,
          providerSettings: { chatProvider: 'codex', chatModel: 'test' },
        },
        null,
        2
      ),
      'utf-8'
    );

    const { ensureSessionTimeline, appendSessionTimelineEntry } =
      await import('./session-timeline-log');
    ensureSessionTimeline(sessionPath);
    appendSessionTimelineEntry(sessionPath, {
      role: 'user',
      content: 'Finish the deployment.',
      timestamp: '2026-03-21T02:00:00.000Z',
    });
    appendSessionTimelineEntry(sessionPath, {
      role: 'assistant',
      content: 'I am wrapping that up.',
      timestamp: '2026-03-21T02:00:01.000Z',
      metadata: { messageType: 'thought' },
    });
    appendSessionTimelineEntry(sessionPath, {
      role: 'tool',
      tool_name: 'p1_system',
      tool_use_id: 'respond-final',
      content: 'PENDING_EXECUTION',
      timestamp: '2026-03-21T02:00:02.000Z',
      metadata: {  isExecuting: true },
      arguments: {
        action: 'respond_to_user',
        finalMessage: 'Done. The restart mechanism now resumes correctly.',
      },
    } as any);
    appendSessionTimelineEntry(sessionPath, {
      role: 'tool',
      tool_name: 'p1_system',
      tool_use_id: 'respond-final',
      content: 'OK',
      timestamp: '2026-03-21T02:00:03.000Z',
      metadata: {  isExecuting: false },
      arguments: {
        action: 'respond_to_user',
        finalMessage: 'Done. The restart mechanism now resumes correctly.',
      },
    } as any);

    appendSessionTimelineEntry(sessionPath, {
      role: 'assistant',
      content: 'The deployment is finished, phrased differently by the provider.',
      timestamp: '2026-03-21T02:00:04.000Z',
      metadata: { messageType: 'thought', providerItemType: 'agent_message' },
    });
    const service = await createService(tmpRoot);
    const conversation = await service.getConversationById(sessionId, agentId);
    const result = await service.getRecentConversations({ agentId, limit: 10 });

    expect(conversation?.messages.map(message => message.content)).toEqual([
      'Finish the deployment.',
      'I am wrapping that up.',
      'Done. The restart mechanism now resumes correctly.',
    ]);
    expect(conversation?.messages.at(-1)).toMatchObject({
      role: 'assistant',
      messageType: 'message',
      toolUseId: 'respond-final',
      metadata: {
        source: 'respond_to_user',
        toolName: 'p1_system',
      },
    });
    // The raw timeline count retains the legacy record; only its chat projection is collapsed.
    expect((result.conversations[0] as any)?.messageCount).toBe(4);
    expect((result.conversations[0] as any)?.preview).toBe(
      'Done. The restart mechanism now resumes correctly.'
    );
    expect(result.conversations[0]?.sessionContext?.recentPreviewLatestMessage).toBe(
      'Done. The restart mechanism now resumes correctly.'
    );
    expect(result.conversations[0]?.sessionContext?.recentPreviewLatestKind).toBe(
      'respond_to_user'
    );
  });

  it('shows a persisted public blocker report in paged task history and the latest status preview', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-chat-history-'));
    const agentId = 'workspace-agent';
    const sessionId = 'session-public-blocker';
    const sessionPath = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId);
    fs.mkdirSync(sessionPath, { recursive: true });
    fs.writeFileSync(
      path.join(sessionPath, 'session-config.json'),
      JSON.stringify({
        agentId,
        providerSettings: { chatProvider: 'codex', chatModel: 'test' },
      })
    );
    const { ensureSessionTimeline, appendSessionTimelineEntry } =
      await import('./session-timeline-log');
    ensureSessionTimeline(sessionPath);
    appendSessionTimelineEntry(sessionPath, {
      role: 'user',
      content: 'Implement the feature.',
      timestamp: '2026-09-24T00:00:00.000Z',
    });
    appendSessionTimelineEntry(sessionPath, {
      role: 'assistant',
      content: 'Starting implementation.',
      timestamp: '2026-09-24T00:00:01.000Z',
      metadata: { messageType: 'message' },
    });
    appendSessionTimelineEntry(sessionPath, {
      role: 'assistant',
      content: 'Blocked: local app is unreachable.',
      timestamp: '2026-09-24T00:00:02.000Z',
      metadata: { provider: 'codex', messageType: 'thought', providerItemType: 'agent_message' },
    });
    const service = await createService(tmpRoot);
    const conversation = await service.getConversationById(sessionId, agentId, {
      includeMessages: true,
      messageLimit: 5,
      messageOffset: 0,
    });
    expect(conversation?.messages.at(-1)).toMatchObject({
      content: 'Blocked: local app is unreachable.',
      messageType: 'message',
    });
    const recent = await service.getRecentConversations({ agentId, limit: 10 });
    expect(recent.conversations[0]?.sessionContext?.recentPreviewLatestMessage).toBe(
      'Blocked: local app is unreachable.'
    );
  });

  it('projects completed speak output as a non-final assistant reply card', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-chat-history-'));
    const agentId = 'workspace-agent';
    const sessionId = 'session-hidden-speak';
    const sessionPath = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId);

    fs.mkdirSync(sessionPath, { recursive: true });
    fs.writeFileSync(
      path.join(sessionPath, 'session-config.json'),
      JSON.stringify({
        agentId,
        providerSettings: { chatProvider: 'codex', chatModel: 'test' },
      }),
      'utf-8'
    );

    const { ensureSessionTimeline, appendSessionTimelineEntry } =
      await import('./session-timeline-log');
    ensureSessionTimeline(sessionPath);
    appendSessionTimelineEntry(sessionPath, {
      role: 'user',
      content: 'Please keep validating this same session.',
      timestamp: '2026-08-28T21:20:43.419Z',
    });
    appendSessionTimelineEntry(sessionPath, {
      role: 'tool',
      tool_name: 'p1_system',
      tool_use_id: 'speak-ack',
      content: 'OK',
      timestamp: '2026-08-28T21:21:28.308Z',
      metadata: {  isExecuting: false },
      arguments: {
        action: 'speak',
        text: 'I received your follow-up and I am continuing validation now.',
      },
    } as any);
    appendSessionTimelineEntry(sessionPath, {
      role: 'assistant',
      content: 'The persisted timeline is correct; I am checking the reply-card projection.',
      timestamp: '2026-08-28T21:21:29.000Z',
      metadata: { messageType: 'thought' },
    });

    const service = await createService(tmpRoot);
    const conversation = await service.getConversationById(sessionId, agentId, {
      includeMessages: true,
      includeToolExecutions: false,
      messageLimit: 20,
      messageOffset: 0,
    });

    expect(conversation?.messages.map(message => message.content)).toEqual([
      'Please keep validating this same session.',
      'I received your follow-up and I am continuing validation now.',
    ]);
    expect(
      conversation?.messages.some(message =>
        String(message.content).includes('checking the reply-card projection')
      )
    ).toBe(false);
    expect(conversation?.messages[1]).toMatchObject({
      role: 'assistant',
      messageType: 'message',
      toolUseId: 'speak-ack',
      metadata: {
        source: 'speak',
        toolName: 'p1_system',
        spoken: true,
      },
    });
    expect(conversation?.messages[1]?.metadata).not.toHaveProperty('providerExitAutoFinalized');
  });

  it('projects only the successful respond_to_user final when retries and auto-finals exist', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-chat-history-'));
    const agentId = 'workspace-agent';
    const sessionId = 'session-triple-final';
    const sessionPath = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId);

    fs.mkdirSync(sessionPath, { recursive: true });
    fs.writeFileSync(
      path.join(sessionPath, 'session-config.json'),
      JSON.stringify(
        {
          agentId,
          providerSettings: { chatProvider: 'codex', chatModel: 'test' },
        },
        null,
        2
      ),
      'utf-8'
    );

    const { ensureSessionTimeline, appendSessionTimelineEntry } =
      await import('./session-timeline-log');
    ensureSessionTimeline(sessionPath);
    appendSessionTimelineEntry(sessionPath, {
      role: 'user',
      content: 'In blank mini chats, show the agent example phrases.',
      timestamp: '2026-08-28T03:08:33.000Z',
    });
    appendSessionTimelineEntry(sessionPath, {
      role: 'tool',
      tool_name: 'p1_system',
      tool_use_id: 'respond-failed',
      content: 'proof.imageAssetUri must be an agent/session-scoped /session-assets/... image URI.',
      timestamp: '2026-08-28T03:52:20.000Z',
      arguments: {
        action: 'respond_to_user',
        finalMessage: 'Implemented and pushed as `522e7f180` with files changed.',
      },
    } as any);
    appendSessionTimelineEntry(sessionPath, {
      role: 'tool',
      tool_name: 'p1_system',
      tool_use_id: 'respond-ok',
      content: 'OK',
      timestamp: '2026-08-28T03:52:24.000Z',
      arguments: {
        action: 'respond_to_user',
        finalMessage:
          'Implemented and pushed as `522e7f180` (`feat(chat): show prompts in blank mini chats`).',
      },
    } as any);
    appendSessionTimelineEntry(sessionPath, {
      role: 'assistant',
      content: 'Implemented and pushed in commit `522e7f180`.',
      timestamp: '2026-08-28T03:52:27.000Z',
      metadata: { messageType: 'message', providerExitAutoFinalized: true },
    });

    const service = await createService(tmpRoot);
    const conversation = await service.getConversationById(sessionId, agentId, {
      includeMessages: true,
    });

    expect(conversation).not.toBeNull();
    expect(
      conversation?.messages
        .filter(message => message.role === 'assistant')
        .map(message => message.content)
    ).toEqual([
      'Implemented and pushed as `522e7f180` (`feat(chat): show prompts in blank mini chats`).',
    ]);
  });

  it('does not project historical background task policy into visible chat messages', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-chat-history-'));
    const agentId = 'workspace-agent';
    const sessionId = 'session-background-task-policy';
    const sessionPath = path.join(tmpRoot, 'sessions', sessionId);

    fs.mkdirSync(sessionPath, { recursive: true });
    fs.writeFileSync(
      path.join(sessionPath, 'session-config.json'),
      JSON.stringify({
        agentId,
        providerSettings: { chatProvider: 'codex', chatModel: 'test' },
      }),
      'utf-8'
    );

    const { ensureSessionTimeline, appendSessionTimelineEntry } =
      await import('./session-timeline-log');
    ensureSessionTimeline(sessionPath);
    appendSessionTimelineEntry(sessionPath, {
      role: 'user',
      content: [
        'BACKGROUND TASK EXECUTION: internal runtime context',
        'PROOF RECOVERY: internal proof policy',
        'CLARIFICATION POLICY: internal clarification policy',
        '',
        'Deploy the mobile app.',
      ].join('\n'),
      timestamp: '2026-03-21T02:00:00.000Z',
    });

    const service = await createService(tmpRoot);
    const conversation = await service.getConversationById(sessionId, agentId);

    expect(conversation?.messages.map(message => message.content)).toEqual([
      'Deploy the mobile app.',
    ]);
  });

  it('restores recurring scheduled prompts verbatim despite legacy visibility metadata', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-scheduled-visible-'));
    try {
      const service = await createService(tmpRoot, undefined, undefined, undefined, true);
      const content = '  BACKGROUND TASK EXECUTION: Check every employee.\n\nReport the exact outcome.  \n';
      for (const timestamp of ['2026-10-07T08:00:00Z', '2026-10-07T09:00:00Z']) {
        await service.logUserMessage('standup-chat', 'manager', {
          content,
          timestamp: new Date(timestamp),
          metadata: { source: 'p1_chat', sourceDetail: 'background_task_execution', hiddenFromConversation: true },
        });
      }
      const conversation = await service.getConversationById('standup-chat', 'manager');
      expect(conversation?.messages.map(message => message.content)).toEqual([content, content]);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('publishes employee reports even when legacy metadata requests hiding', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-employee-live-'));
    const service = await createService(tmpRoot, undefined, undefined, undefined, true);
    const orchestrator = await import('./chat-orchestrator-service');
    const emit = jest.spyOn(orchestrator, 'emitEventToSession').mockReturnValue(true);
    try {
      const author = { kind: 'agent', id: 'employee', displayName: 'Agle' };
      await service.logUserMessage('manager-chat', 'manager', {
        content: 'The follow-up is underway.',
        timestamp: new Date('2026-09-09T07:43:29Z'),
        metadata: { source: 'employee_task_report', author, clientMessageId: 'report-1' },
      });
      expect(emit).toHaveBeenCalledTimes(1);
      expect(emit).toHaveBeenCalledWith(
        'manager-chat',
        expect.objectContaining({
          type: 'message_added',
          message: expect.objectContaining({
            role: 'user',
            content: 'The follow-up is underway.',
            metadata: expect.objectContaining({
              author,
              clientMessageId: 'report-1',
              timelineSequence: expect.any(Number),
            }),
          }),
        })
      );
      await service.logUserMessage('manager-chat', 'manager', {
        content: 'Internal coordination.',
        timestamp: new Date(),
        metadata: { source: 'employee_task_report', author, hiddenFromConversation: true },
      });
      expect(emit).toHaveBeenCalledTimes(2);
    } finally {
      emit.mockRestore();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('publishes agent coordination live and restores its full authored message from history', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-agent-coordination-'));
    const service = await createService(tmpRoot, undefined, undefined, undefined, true);
    const orchestrator = await import('./chat-orchestrator-service');
    const emit = jest.spyOn(orchestrator, 'emitEventToSession').mockReturnValue(true);
    try {
      const author = { kind: 'agent', id: 'sender-agent', displayName: 'Miki' };
      const content = 'The fix is verified.\n\nFull evidence: preserve this second paragraph.';
      await service.logUserMessage('recipient-chat', 'recipient', {
        content, timestamp: new Date(), metadata: { source: 'agent_coordination', author },
      });
      expect(emit).toHaveBeenCalledTimes(1);
      expect(emit).toHaveBeenCalledWith('recipient-chat', expect.objectContaining({
        type: 'message_added',
        message: expect.objectContaining({ content, metadata: expect.objectContaining({ author }) }),
      }));
      const conversation = await service.getConversationById('recipient-chat', 'recipient');
      expect(conversation?.messages.map(message => message.content)).toEqual([content]);
      expect(conversation?.messages[0].metadata?.author).toEqual(author);
      await service.logUserMessage('recipient-chat', 'recipient', {
        content: 'Review feedback', timestamp: new Date(),
        metadata: { source: 'agent_coordination', author, completionProofFollowUp: true, hiddenFromConversation: true },
      });
      expect(emit).toHaveBeenCalledTimes(2);
      const refreshed = await service.getConversationById('recipient-chat', 'recipient');
      expect(refreshed?.messages.map(message => message.content)).toEqual([content, 'Review feedback']);
    } finally {
      emit.mockRestore();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('publishes spoken user turns and coordination live', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-spoken-live-'));
    const service = await createService(tmpRoot, undefined, undefined, undefined, true);
    const orchestrator = await import('./chat-orchestrator-service');
    const emit = jest.spyOn(orchestrator, 'emitEventToSession').mockReturnValue(true);
    try {
      const author = { kind: 'user', id: 'voice-user', displayName: 'Voice user' };
      await service.logUserMessage('voice-chat', 'employee', {
        content: 'The copper lantern has eight doors.',
        timestamp: new Date('2026-10-02T16:51:36Z'),
        metadata: { source: 'queued_user_message', author, clientMessageId: 'spoken-turn-1' },
      });
      const conversation = await service.getConversationById('voice-chat', 'employee');
      expect(conversation?.messages[0].content).toBe('The copper lantern has eight doors.');
      expect(emit).toHaveBeenCalledWith('voice-chat', expect.objectContaining({
        type: 'message_added',
        message: expect.objectContaining({
          role: 'user', content: conversation?.messages[0].content,
          metadata: expect.objectContaining({ author, clientMessageId: 'spoken-turn-1', timelineSequence: expect.any(Number) }),
        }),
      }));
      await service.logUserMessage('voice-chat', 'employee', {
        content: 'Coordination message.', timestamp: new Date(),
        metadata: { source: 'agent_coordination', hiddenFromConversation: true },
      });
      expect(emit).toHaveBeenCalledTimes(2);
    } finally {
      emit.mockRestore();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('includes resume_user_message in LLM context by default', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-chat-history-'));
    const agentId = 'agent-test';
    const sessionId = 'session-resume-message';
    const sessionPath = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId);
    fs.mkdirSync(sessionPath, { recursive: true });

    const syncChatSessionTaskMetadata = jest.fn().mockResolvedValue(null);
    const applyChatSessionTaskLifecycleEvent = jest.fn().mockResolvedValue(null);
    const service = await createService(tmpRoot, undefined, {
      syncChatSessionTaskMetadata,
      applyChatSessionTaskLifecycleEvent,
    });
    await service.logUserMessage(sessionId, agentId, {
      content: 'Please continue with the bug fixes.',
      timestamp: new Date('2026-02-13T03:00:00.000Z'),
      metadata: { source: 'resume_user_message' },
    });

    const { readAllSessionTimelineEntries } = await import('./session-timeline-log');
    const entries = readAllSessionTimelineEntries(sessionPath);
    const lastEntry = entries[entries.length - 1] as {
      role?: string;
      metadata?: { source?: string; excludeFromLLM?: boolean };
    };

    expect(lastEntry.role).toBe('user');
    expect(lastEntry.metadata?.source).toBe('resume_user_message');
    expect(lastEntry.metadata?.excludeFromLLM).toBe(false);
    expect(applyChatSessionTaskLifecycleEvent).toHaveBeenCalledWith(
      sessionId,
      'user_message',
      'Please continue with the bug fixes.'
    );
  });

  it('exposes persisted provider recovery input without treating it as user activity', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-chat-history-'));
    const agentId = 'agent-test';
    const sessionId = 'session-hidden-provider-recovery';
    const sessionPath = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId);
    fs.mkdirSync(sessionPath, { recursive: true });

    const applyChatSessionTaskLifecycleEvent = jest.fn().mockResolvedValue(null);
    const service = await createService(tmpRoot, undefined, {
      applyChatSessionTaskLifecycleEvent,
    }, undefined, true);
    await service.logUserMessage(sessionId, agentId, {
      content: 'Continue.',
      timestamp: new Date('2026-08-01T09:22:22.762Z'),
      metadata: {
        source: 'task_provider_recovery',
      },
    });

    const { readAllSessionTimelineEntries } = await import('./session-timeline-log');
    const entries = readAllSessionTimelineEntries(sessionPath);
    expect(entries.at(-1)).toMatchObject({
      role: 'user',
      content: 'Continue.',
      metadata: {
        source: 'task_provider_recovery',
        excludeFromLLM: false,
      },
    });
    expect(applyChatSessionTaskLifecycleEvent).not.toHaveBeenCalled();

    const conversation = await service.getConversationById(sessionId, agentId);
    expect(conversation?.messages.map(message => message.content)).toEqual(['Continue.']);
  });

  it('excludes tool-only sessions even when legacy visibility metadata is present', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-chat-history-'));
    const agentId = 'root-agent';
    const sessionId = 'session-empty-recent';
    const sessionPath = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId);
    fs.mkdirSync(sessionPath, { recursive: true });

    fs.writeFileSync(sessionPath + '/agents.md', '- **Agent Name**: Test Agent\n', 'utf-8');
    fs.writeFileSync(
      path.join(sessionPath, 'session-config.json'),
      JSON.stringify(
        {
          providerSettings: { chatProvider: 'codex', chatModel: 'test' },
          updatedAt: '2026-03-09T23:04:03.851Z',
          lastDialogContent: 'Hey! Ready when you are.',
        },
        null,
        2
      ),
      'utf-8'
    );

    const { ensureSessionTimeline, appendSessionTimelineEntry } =
      await import('./session-timeline-log');
    ensureSessionTimeline(sessionPath);
    appendSessionTimelineEntry(sessionPath, {
      role: 'tool',
      tool_name: 'p1_todo',
      tool_use_id: 'tool-hidden',
      content: 'Todo List:\n(No todos matching filter)',
      arguments: { action: 'view', x_aglit_ai_tool_reason: 'UI: Load todo list' },
      is_error: false,
      timestamp: '2026-03-09T23:04:12.839Z',
      metadata: {
        hiddenFromConversation: true,
        isExecuting: false,
      },
    });

    const service = await createService(tmpRoot, undefined, undefined, undefined, true);
    const result = await service.getRecentConversations({ agentId, limit: 10 });

    expect(result.conversations.map(conversation => conversation.id)).not.toContain(sessionId);
  });

  it('includes recent sessions when firstUserMessage exists even if awaitingUserMessage is true', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-chat-history-'));
    const agentId = 'agent-test';
    const sessionId = 'session-awaiting-with-first-user';
    const sessionPath = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId);
    fs.mkdirSync(sessionPath, { recursive: true });

    fs.writeFileSync(sessionPath + '/agents.md', '- **Agent Name**: Test Agent\n', 'utf-8');
    fs.writeFileSync(
      path.join(sessionPath, 'session-config.json'),
      JSON.stringify(
        {
          providerSettings: { chatProvider: 'codex', chatModel: 'test' },
          updatedAt: '2026-03-10T12:00:00.000Z',
          hiddenUntilUserMessage: true,
          awaitingUserMessage: true,
          firstUserMessage: 'Please fix recents pagination.',
        },
        null,
        2
      ),
      'utf-8'
    );

    const { ensureSessionTimeline, appendSessionTimelineEntry } =
      await import('./session-timeline-log');
    ensureSessionTimeline(sessionPath);
    appendSessionTimelineEntry(sessionPath, {
      role: 'user',
      content: 'Please fix recents pagination.',
      timestamp: '2026-03-10T12:00:00.500Z',
    });
    appendSessionTimelineEntry(sessionPath, {
      role: 'tool',
      tool_name: 'p1_todo',
      tool_use_id: 'tool-awaiting',
      content: 'Todo List:\n(No todos matching filter)',
      arguments: { action: 'view' },
      is_error: false,
      timestamp: '2026-03-10T12:00:01.000Z',
      metadata: {  isExecuting: false },
    });

    const service = await createService(tmpRoot);
    const result = await service.getRecentConversations({ agentId, limit: 10 });

    expect(result.conversations.map(conversation => conversation.id)).toContain(sessionId);
  });

  it('repairs legacy awaiting flags when a later respond_to_user event completed the turn', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-chat-history-'));
    const agentId = 'agent-test';
    const sessionId = 'session-legacy-respond-waiter';
    const sessionPath = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId);
    fs.mkdirSync(sessionPath, { recursive: true });
    fs.writeFileSync(sessionPath + '/agents.md', '- **Agent Name**: Test Agent\n', 'utf-8');
    fs.writeFileSync(
      path.join(sessionPath, 'session-config.json'),
      JSON.stringify({
        updatedAt: '2026-03-10T12:00:02.000Z',
        hiddenUntilUserMessage: true,
        awaitingUserMessage: true,
        firstUserMessage: 'Finish this turn.',
      }),
      'utf-8'
    );

    const { ensureSessionTimeline, appendSessionTimelineEntry } =
      await import('./session-timeline-log');
    ensureSessionTimeline(sessionPath);
    appendSessionTimelineEntry(sessionPath, {
      role: 'user',
      content: 'Finish this turn.',
      timestamp: '2026-03-10T12:00:00.000Z',
    });
    appendSessionTimelineEntry(sessionPath, {
      role: 'tool',
      tool_name: 'p1_system',
      tool_use_id: 'respond-complete',
      content: 'Response delivered to the user.',
      arguments: { action: 'respond_to_user', finalMessage: 'Done.' },
      is_error: false,
      timestamp: '2026-03-10T12:00:01.000Z',
      metadata: { isExecuting: false },
    });

    const service = await createService(tmpRoot);
    const conversation = await service.getConversationById(sessionId, agentId);
    expect(conversation?.sessionContext?.awaitingUserMessage).toBeUndefined();
    expect(conversation?.sessionContext?.hiddenUntilUserMessage).toBeUndefined();

    let config = JSON.parse(
      fs.readFileSync(path.join(sessionPath, 'session-config.json'), 'utf-8')
    );
    for (let attempt = 0; attempt < 40 && config.awaitingUserMessage !== false; attempt += 1) {
      await new Promise(resolve => setTimeout(resolve, 25));
      config = JSON.parse(fs.readFileSync(path.join(sessionPath, 'session-config.json'), 'utf-8'));
    }
    expect(config.awaitingUserMessage).toBe(false);
    expect(config.hiddenUntilUserMessage).toBe(false);
  });

  it('filters recent conversations by exact remote auth user email when requested', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-chat-history-'));
    const agentId = 'agent-test';
    const { ensureSessionTimeline, appendSessionTimelineEntry } =
      await import('./session-timeline-log');

    const createRemoteSession = (sessionId: string, userEmail?: string) => {
      const sessionPath = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId);
      fs.mkdirSync(sessionPath, { recursive: true });
      fs.writeFileSync(sessionPath + '/agents.md', '- **Agent Name**: Test Agent\n', 'utf-8');
      fs.writeFileSync(
        path.join(sessionPath, 'session-config.json'),
        JSON.stringify(
          {
            providerSettings: { chatProvider: 'codex', chatModel: 'test' },
            ...(userEmail
              ? { remoteAuth: { authMode: 'email', userEmail }, updatedAt: '2026-04-01T12:00:00Z' }
              : { updatedAt: '2026-04-01T12:00:00Z' }),
          },
          null,
          2
        ),
        'utf-8'
      );
      ensureSessionTimeline(sessionPath);
      appendSessionTimelineEntry(sessionPath, {
        role: 'user',
        content: `Hello from ${sessionId}`,
        timestamp: '2026-04-01T12:00:01.000Z',
      });
    };

    createRemoteSession('session-alice', 'alice@example.com');
    createRemoteSession('session-bob', 'bob@example.com');
    createRemoteSession('session-local');

    const service = await createService(tmpRoot);
    const result = await service.getRecentConversations({
      agentId,
      limit: 10,
      remoteAuthUserEmail: 'alice@example.com',
    });
    const partialResult = await service.getRecentConversations({
      agentId,
      limit: 10,
      remoteAuthUserEmail: 'example.com',
    });

    expect(result.conversations.map(conversation => conversation.id)).toEqual(['session-alice']);
    expect(partialResult.conversations).toHaveLength(0);
  });

  it('keeps local agent conversations visible when no identity filter is requested', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-chat-history-'));
    const agentId = 'agent-test';
    const { ensureSessionTimeline, appendSessionTimelineEntry } =
      await import('./session-timeline-log');

    const createLocalSession = (sessionId: string, userEmail?: string) => {
      const sessionPath = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId);
      fs.mkdirSync(sessionPath, { recursive: true });
      fs.writeFileSync(sessionPath + '/agents.md', '- **Agent Name**: Test Agent\n', 'utf-8');
      fs.writeFileSync(
        path.join(sessionPath, 'session-config.json'),
        JSON.stringify(
          {
            providerSettings: { chatProvider: 'codex', chatModel: 'test' },
            ...(userEmail ? { remoteAuth: { authMode: 'email', userEmail } } : {}),
            updatedAt: '2026-04-01T12:00:00Z',
          },
          null,
          2
        ),
        'utf-8'
      );
      ensureSessionTimeline(sessionPath);
      appendSessionTimelineEntry(sessionPath, {
        role: 'user',
        content: `Hello from ${sessionId}`,
        timestamp: '2026-04-01T12:00:01.000Z',
      });
    };

    createLocalSession('session-task');
    createLocalSession('session-alice', 'alice@example.com');
    createLocalSession('session-local');

    const service = await createService(tmpRoot);
    const result = await service.getRecentConversations({
      agentId,
      limit: 10,
    });

    expect(result.conversations.map(conversation => conversation.id).sort()).toEqual([
      'session-alice',
      'session-local',
      'session-task',
    ]);
  });

  it('reads only the primary agent history even when another agent has the same sessionId', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-chat-history-'));
    const agentId = 'delegated-agent';
    const sessionId = 'session-cross-agent-merge';
    const delegatedSessionPath = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId);
    const rootSessionPath = path.join(tmpRoot, 'agents', 'root-agent', 'sessions', sessionId);

    fs.mkdirSync(delegatedSessionPath, { recursive: true });
    fs.mkdirSync(rootSessionPath, { recursive: true });

    fs.writeFileSync(
      path.join(delegatedSessionPath, 'session-config.json'),
      JSON.stringify({ providerSettings: { chatProvider: 'codex', chatModel: 'test' } }, null, 2),
      'utf-8'
    );
    fs.writeFileSync(
      path.join(rootSessionPath, 'session-config.json'),
      JSON.stringify({ providerSettings: { chatProvider: 'codex', chatModel: 'test' } }, null, 2),
      'utf-8'
    );

    const { ensureSessionTimeline, appendSessionTimelineEntry } =
      await import('./session-timeline-log');
    ensureSessionTimeline(delegatedSessionPath);
    ensureSessionTimeline(rootSessionPath);

    appendSessionTimelineEntry(delegatedSessionPath, {
      role: 'user',
      content: 'Implement LinkedIn API support.',
      timestamp: '2026-03-13T07:30:00.000Z',
    });
    appendSessionTimelineEntry(delegatedSessionPath, {
      role: 'assistant',
      content: 'Inspecting LinkedIn OAuth and tool wiring now.',
      timestamp: '2026-03-13T07:30:01.000Z',
      metadata: { messageType: 'thought' },
    });
    appendSessionTimelineEntry(delegatedSessionPath, {
      role: 'tool',
      tool_name: 'p1_file',
      tool_use_id: 'delegated-search',
      content: 'search complete',
      arguments: { action: 'search_paths', query: '*linkedin*' },
      is_error: false,
      timestamp: '2026-03-13T07:30:02.000Z',
      metadata: { provider: 'mcp' },
    });
    appendSessionTimelineEntry(rootSessionPath, {
      role: 'tool',
      tool_name: 'p1_chat',
      tool_use_id: 'root-dispatch',
      content: 'delegated session created',
      arguments: { action: 'send_message' },
      is_error: false,
      timestamp: '2026-03-13T07:29:59.000Z',
      metadata: { provider: 'mcp' },
    });

    const service = await createService(tmpRoot);
    const conversation = await service.getConversationById(sessionId, agentId);

    expect(conversation).not.toBeNull();
    expect(conversation!.agentId).toBe(agentId);
    expect(conversation!.messages.map(message => message.content)).toEqual([
      'Implement LinkedIn API support.',
      'Inspecting LinkedIn OAuth and tool wiring now.',
    ]);
    expect(conversation!.toolExecutions.map(tool => tool.id)).toEqual(['delegated-search']);
    expect(conversation!.sessionContext?.totalMessages).toBe(2);
    expect(conversation!.sessionContext?.totalToolCalls).toBe(1);
  });

  it('preserves requested-agent title and first message when a root follow-up is visible', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-chat-history-'));
    const agentId = 'delegated-agent';
    const sessionId = 'session-interrupted-follow-up';
    const delegatedSessionPath = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId);
    const rootSessionPath = path.join(tmpRoot, 'agents', 'root-agent', 'sessions', sessionId);

    fs.mkdirSync(delegatedSessionPath, { recursive: true });
    fs.mkdirSync(rootSessionPath, { recursive: true });
    fs.writeFileSync(
      path.join(delegatedSessionPath, 'session-config.json'),
      JSON.stringify({ title: 'Original explicit title' }, null, 2),
      'utf-8'
    );
    fs.writeFileSync(path.join(rootSessionPath, 'session-config.json'), '{}', 'utf-8');

    const { ensureSessionTimeline, appendSessionTimelineEntry } =
      await import('./session-timeline-log');
    ensureSessionTimeline(delegatedSessionPath);
    ensureSessionTimeline(rootSessionPath);
    appendSessionTimelineEntry(delegatedSessionPath, {
      role: 'user',
      content: 'Original user request',
      hidden: true,
      timestamp: '2026-08-31T07:00:00.000Z',
    });
    appendSessionTimelineEntry(rootSessionPath, {
      role: 'user',
      content: 'Later interrupted follow-up',
      timestamp: '2026-08-31T07:01:00.000Z',
    });

    const service = await createService(tmpRoot);
    const conversation = await service.getConversationById(sessionId, agentId, {
      includeMessages: false,
      includeToolExecutions: false,
    });

    expect(conversation).not.toBeNull();
    expect(conversation!.id).toBe(sessionId);
    expect(conversation!.agentId).toBe(agentId);
    expect(conversation!.title).toBe('Original explicit title');
    expect(conversation!.sessionContext?.titleSource).toBe('explicit');
    expect(
      (conversation!.sessionContext as { firstUserMessage?: string } | undefined)?.firstUserMessage
    ).toBe('Original user request');
  });

  it('does not use continuation follow-up text as the recents title', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-chat-history-'));
    const agentId = 'aglit-agle-agent';
    const sessionId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeffff';
    const sessionPath = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId);
    fs.mkdirSync(sessionPath, { recursive: true });
    fs.writeFileSync(
      path.join(sessionPath, 'session-config.json'),
      JSON.stringify({ title: 'Continue from where you left off.' }, null, 2),
      'utf-8'
    );

    const { ensureSessionTimeline, appendSessionTimelineEntry } =
      await import('./session-timeline-log');
    ensureSessionTimeline(sessionPath);
    appendSessionTimelineEntry(sessionPath, {
      role: 'user',
      content: 'Continue from where you left off.',
      timestamp: '2026-09-03T19:50:00.000Z',
    });
    appendSessionTimelineEntry(sessionPath, {
      role: 'user',
      content: 'Fix recents titles and agent names',
      timestamp: '2026-09-03T19:51:00.000Z',
    });

    const service = await createService(tmpRoot);
    const conversation = await service.getConversationById(sessionId, agentId, {
      includeMessages: false,
      includeToolExecutions: false,
    });

    expect(conversation).not.toBeNull();
    expect(conversation!.title.toLowerCase()).not.toContain('continue from where you left off');
    expect(conversation!.title).toBe('Fix recents titles and agent names');
  });

  it('keeps reused session ids isolated to the explicitly requested owner', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-chat-history-'));
    const delegatedAgentId = 'gizmo-agent';
    const sessionId = 'session-root-should-not-steal-primary';
    const delegatedSessionPath = path.join(
      tmpRoot,
      'agents',
      delegatedAgentId,
      'sessions',
      sessionId
    );
    const rootSessionPath = path.join(tmpRoot, 'agents', 'root-agent', 'sessions', sessionId);

    fs.mkdirSync(delegatedSessionPath, { recursive: true });
    fs.mkdirSync(rootSessionPath, { recursive: true });

    fs.writeFileSync(delegatedSessionPath + '/agents.md', '- **Agent Name**: Gizmo\n', 'utf-8');
    fs.writeFileSync(rootSessionPath + '/agents.md', '- **Agent Name**: Lucas\n', 'utf-8');
    fs.writeFileSync(
      path.join(delegatedSessionPath, 'session-config.json'),
      JSON.stringify({ providerSettings: { chatProvider: 'codex', chatModel: 'test' } }, null, 2),
      'utf-8'
    );
    fs.writeFileSync(
      path.join(rootSessionPath, 'session-config.json'),
      JSON.stringify({ providerSettings: { chatProvider: 'codex', chatModel: 'test' } }, null, 2),
      'utf-8'
    );

    const { ensureSessionTimeline, appendSessionTimelineEntry } =
      await import('./session-timeline-log');
    ensureSessionTimeline(delegatedSessionPath);
    ensureSessionTimeline(rootSessionPath);

    appendSessionTimelineEntry(delegatedSessionPath, {
      role: 'user',
      content: 'Debug the remote workspace approvals.',
      timestamp: '2026-03-24T21:31:38.753Z',
    });
    appendSessionTimelineEntry(delegatedSessionPath, {
      role: 'tool',
      tool_name: 'p1_file',
      tool_use_id: 'delegated-search',
      content: 'PENDING_EXECUTION',
      arguments: { action: 'search_content', pattern: 'remote-access/public' },
      is_error: false,
      timestamp: '2026-03-24T21:37:42.024Z',
      metadata: { provider: 'mcp', isExecuting: true },
    });
    appendSessionTimelineEntry(rootSessionPath, {
      role: 'user',
      content: 'continue',
      timestamp: '2026-03-24T21:41:32.656Z',
    });
    appendSessionTimelineEntry(rootSessionPath, {
      role: 'assistant',
      content: 'Hello Allen! How can I help you today?',
      timestamp: '2026-03-24T21:42:27.377Z',
    });

    const service = await createService(tmpRoot);
    const conversation = await service.getConversationById(sessionId, delegatedAgentId);

    expect(conversation).not.toBeNull();
    expect(conversation!.agentId).toBe(delegatedAgentId);
    expect(conversation!.agentName).toBe('Gizmo');
    expect(conversation!.messages.map(message => message.content)).toEqual([
      'Debug the remote workspace approvals.',
    ]);
    const root = await service.getConversationById(sessionId, 'root-agent');
    expect(root?.messages.map(message => message.content)).toEqual([
      'continue',
      'Hello Allen! How can I help you today?',
    ]);
  });

  it('lists recents from the requested agent session without scanning other agent archives', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-chat-history-'));
    const agentId = 'delegated-agent';
    const sessionId = 'session-recent-owned-preview';
    const delegatedSessionPath = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId);
    const otherAgentPath = path.join(
      tmpRoot,
      'agents',
      'root-agent',
      'sessions',
      'unrelated-archive-session'
    );

    fs.mkdirSync(delegatedSessionPath, { recursive: true });
    fs.mkdirSync(otherAgentPath, { recursive: true });
    fs.writeFileSync(
      delegatedSessionPath + '/agents.md',
      '- **Agent Name**: Delegated Agent\n',
      'utf-8'
    );
    fs.writeFileSync(
      path.join(delegatedSessionPath, 'session-config.json'),
      JSON.stringify({ providerSettings: { chatProvider: 'codex', chatModel: 'test' } }, null, 2),
      'utf-8'
    );
    fs.writeFileSync(
      path.join(otherAgentPath, 'session-config.json'),
      JSON.stringify({ agentId: 'root-agent' }, null, 2),
      'utf-8'
    );

    const { ensureSessionTimeline, appendSessionTimelineEntry } =
      await import('./session-timeline-log');
    ensureSessionTimeline(delegatedSessionPath);
    appendSessionTimelineEntry(delegatedSessionPath, {
      role: 'user',
      content: 'Show me the latest photo from this session.',
      timestamp: '2026-03-13T12:00:00.000Z',
    });

    const previewFilePath = path.join(delegatedSessionPath, 'file-previews', 'latest-preview.jpg');
    fs.mkdirSync(path.dirname(previewFilePath), { recursive: true });
    fs.writeFileSync(previewFilePath, 'preview', 'utf-8');

    const service = await createService(tmpRoot, {
      getStreamStateAsync: async (currentAgentId: string, currentSessionId: string) => {
        if (currentAgentId !== agentId || currentSessionId !== sessionId) {
          return {};
        }
        return {
          'owned-preview': {
            streamId: 'owned-preview',
            appId: 'file',
            appName: 'File',
            frames: [{ type: 'visual', path: previewFilePath, timestamp: Date.now() }],
          },
        };
      },
    });

    const result = await service.getRecentConversations({ agentId, limit: 10 });
    const conversation = result.conversations.find(item => item.id === sessionId);

    expect(result.totalCount).toBe(1);
    expect(conversation).toBeTruthy();
    expect((conversation!.sessionContext as any)?.recentPreviewFramePath).toBe(
      toExpectedHostFilePreviewUri(agentId, sessionId, previewFilePath)
    );
  });

  it('keeps persisted recent preview frames when merging the same session across agents after restart', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-chat-history-'));
    const primaryAgentId = 'root-agent';
    const secondaryAgentId = 'myra-personalization';
    const sessionId = 'session-recent-cross-agent-persisted-preview';
    const primarySessionPath = path.join(tmpRoot, 'agents', primaryAgentId, 'sessions', sessionId);
    const secondarySessionPath = path.join(
      tmpRoot,
      'agents',
      secondaryAgentId,
      'sessions',
      sessionId
    );

    fs.mkdirSync(primarySessionPath, { recursive: true });
    fs.mkdirSync(secondarySessionPath, { recursive: true });

    fs.writeFileSync(primarySessionPath + '/agents.md', '- **Agent Name**: Root Agent\n', 'utf-8');
    fs.writeFileSync(secondarySessionPath + '/agents.md', '- **Agent Name**: Myra\n', 'utf-8');
    fs.writeFileSync(
      path.join(primarySessionPath, 'session-config.json'),
      JSON.stringify({ providerSettings: { chatProvider: 'codex', chatModel: 'test' } }, null, 2),
      'utf-8'
    );
    fs.writeFileSync(
      path.join(secondarySessionPath, 'session-config.json'),
      JSON.stringify({ providerSettings: { chatProvider: 'codex', chatModel: 'test' } }, null, 2),
      'utf-8'
    );

    const { ensureSessionTimeline, appendSessionTimelineEntry } =
      await import('./session-timeline-log');
    ensureSessionTimeline(primarySessionPath);
    ensureSessionTimeline(secondarySessionPath);

    appendSessionTimelineEntry(primarySessionPath, {
      role: 'user',
      content: 'Refresh my media pack.',
      timestamp: '2026-03-14T01:00:00.000Z',
    });
    appendSessionTimelineEntry(secondarySessionPath, {
      role: 'assistant',
      content: 'Inspecting recent photos now.',
      timestamp: '2026-03-14T01:00:10.000Z',
    });

    const previewFilePath = path.join(os.tmpdir(), 'aglit-persisted-preview.jpg');
    fs.writeFileSync(previewFilePath, 'preview', 'utf-8');
    fs.mkdirSync(path.join(secondarySessionPath, 'live-streams'), { recursive: true });
    fs.writeFileSync(
      path.join(secondarySessionPath, 'live-streams', 'state.json'),
      JSON.stringify(
        {
          'photo-preview': {
            streamId: 'photo-preview',
            appId: 'file',
            appName: 'File',
            frames: [{ type: 'visual', path: previewFilePath, timestamp: Date.now() }],
          },
        },
        null,
        2
      ),
      'utf-8'
    );

    const service = await createService(tmpRoot, { getStreamState: () => ({}) });
    const result = await service.getRecentConversations({
      agentId: secondaryAgentId,
      limit: 10,
    });
    const conversation = result.conversations.find(item => item.id === sessionId);

    expect(conversation).toBeTruthy();
    expect((conversation?.sessionContext as any)?.recentPreviewFramePath).toBe(
      toExpectedHostFilePreviewUri(secondaryAgentId, sessionId, previewFilePath)
    );
  });

  it('returns hasMore=true when more sessions exist beyond the page limit', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-chat-history-'));
    const agentId = 'agent-test';
    const { ensureSessionTimeline, appendSessionTimelineEntry } =
      await import('./session-timeline-log');

    for (let index = 0; index < 2; index += 1) {
      const sessionId = `session-pagination-${index}`;
      const sessionPath = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId);
      fs.mkdirSync(sessionPath, { recursive: true });

      fs.writeFileSync(sessionPath + '/agents.md', '- **Agent Name**: Test Agent\n', 'utf-8');
      fs.writeFileSync(
        path.join(sessionPath, 'session-config.json'),
        JSON.stringify(
          {
            providerSettings: { chatProvider: 'codex', chatModel: 'test' },
            updatedAt: `2026-03-10T12:00:0${index}.000Z`,
          },
          null,
          2
        ),
        'utf-8'
      );

      ensureSessionTimeline(sessionPath);
      appendSessionTimelineEntry(sessionPath, {
        role: 'user',
        content: `User message ${index}`,
        timestamp: `2026-03-10T12:00:0${index}.100Z`,
      });
      appendSessionTimelineEntry(sessionPath, {
        role: 'tool',
        tool_name: 'p1_todo',
        tool_use_id: `tool-pagination-${index}`,
        content: 'Todo List:\n(No todos matching filter)',
        arguments: { action: 'view' },
        is_error: false,
        timestamp: `2026-03-10T12:00:0${index}.200Z`,
      });
    }

    const service = await createService(tmpRoot);
    const page1 = await service.getRecentConversations({ agentId, limit: 1, offset: 0 });
    const page2 = await service.getRecentConversations({ agentId, limit: 1, offset: 1 });

    expect(page1.conversations).toHaveLength(1);
    expect(page1.hasMore).toBe(true);
    expect(page2.conversations).toHaveLength(1);
    expect(page1.conversations[0].id).not.toBe(page2.conversations[0].id);
  });

  it('refreshes recent preview frame when only live-stream files change', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-chat-history-'));
    const agentId = 'agent-test';
    const sessionId = 'session-live-stream-preview';
    const sessionPath = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId);
    fs.mkdirSync(sessionPath, { recursive: true });
    fs.writeFileSync(sessionPath + '/agents.md', '- **Agent Name**: Test Agent\n', 'utf-8');
    fs.writeFileSync(
      path.join(sessionPath, 'session-config.json'),
      JSON.stringify({ providerSettings: { chatProvider: 'codex', chatModel: 'test' } }, null, 2),
      'utf-8'
    );

    const { ensureSessionTimeline, appendSessionTimelineEntry } =
      await import('./session-timeline-log');
    ensureSessionTimeline(sessionPath);
    appendSessionTimelineEntry(sessionPath, {
      role: 'user',
      content: 'show latest media',
      timestamp: '2026-03-11T12:00:00.000Z',
    });

    const liveStreamsDir = path.join(sessionPath, 'live-streams');
    fs.mkdirSync(liveStreamsDir, { recursive: true });
    const liveStreamStatePath = path.join(liveStreamsDir, 'state.json');
    fs.writeFileSync(liveStreamStatePath, '{}', 'utf-8');

    let streamState: Record<string, unknown> = {};
    const service = await createService(tmpRoot, {
      getStreamState: () => streamState,
    });
    const toolProofScanSpy = jest.spyOn(service as any, 'resolveRecentPreviewFramePathFromToolUse');

    const firstResult = await service.getRecentConversations({ agentId, limit: 10 });
    const firstConversation = firstResult.conversations.find(
      conversation => conversation.id === sessionId
    );
    const firstContext =
      (firstConversation?.sessionContext as Record<string, unknown> | undefined) ?? undefined;
    expect(firstContext?.recentPreviewFramePath).toBeUndefined();
    expect(toolProofScanSpy).toHaveBeenCalledTimes(1);

    const previewFilePath = path.join(sessionPath, 'file-previews', 'latest-preview.jpg');
    fs.mkdirSync(path.dirname(previewFilePath), { recursive: true });
    fs.writeFileSync(previewFilePath, 'preview', 'utf-8');
    streamState = {
      'stream-1': {
        streamId: 'stream-1',
        appId: 'file',
        appName: 'File',
        frames: [{ type: 'visual', path: previewFilePath, timestamp: Date.now() }],
      },
    };
    fs.writeFileSync(liveStreamStatePath, JSON.stringify({ updatedAt: Date.now() }), 'utf-8');

    const secondResult = await service.getRecentConversations({ agentId, limit: 10 });
    const secondConversation = secondResult.conversations.find(
      conversation => conversation.id === sessionId
    );
    const secondContext =
      (secondConversation?.sessionContext as Record<string, unknown> | undefined) ?? undefined;
    expect(secondContext?.recentPreviewFramePath).toBe(
      toExpectedHostFilePreviewUri(agentId, sessionId, previewFilePath)
    );
    expect(toolProofScanSpy).toHaveBeenCalledTimes(1);
  });

  it('does not promote an incidental tool screenshot into a recent conversation preview', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-chat-history-'));
    const agentId = 'agent-test';
    const sessionId = 'session-incidental-tool-preview';
    const sessionPath = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId);
    const toolUsePath = path.join(sessionPath, 'tool-use');
    const previewFilePath = path.join(sessionPath, 'browser', 'readiness-tab.png');
    fs.mkdirSync(toolUsePath, { recursive: true });
    fs.mkdirSync(path.dirname(previewFilePath), { recursive: true });
    fs.writeFileSync(previewFilePath, 'preview', 'utf-8');
    fs.writeFileSync(
      path.join(toolUsePath, '2026-08-31T12-00-00-000Z_browser.json'),
      JSON.stringify({
        request: { toolName: 'p1_browser', arguments: { action: 'view' } },
        response: { _meta: { afterFrame: { path: previewFilePath } } },
      }),
      'utf-8'
    );

    const service = await createService(tmpRoot);
    await expect(
      (service as any).resolveRecentPreviewFramePathFromToolUse(sessionPath)
    ).resolves.toBeUndefined();
    await expect(
      (service as any).resolveRecentPreviewFramePath(
        {
          'browser-readiness': {
            streamId: 'browser-readiness',
            appId: 'com.google.Chrome',
            appName: 'Google Chrome',
            tabId: '42',
            tabUrl: 'https://example.com',
            frames: [{ type: 'visual', path: previewFilePath, timestamp: Date.now() }],
          },
        },
        sessionPath
      )
    ).resolves.toBeUndefined();

    fs.writeFileSync(
      path.join(toolUsePath, '2026-08-31T12-00-01-000Z_respond.json'),
      JSON.stringify({
        request: {
          toolName: 'p1_system',
          arguments: {
            action: 'respond_to_user',
            proof: { imageAssetUri: previewFilePath },
          },
        },
      }),
      'utf-8'
    );

    await expect(
      (service as any).resolveRecentPreviewFramePathFromToolUse(sessionPath)
    ).resolves.toBe(toExpectedHostFilePreviewUri(agentId, sessionId, previewFilePath));

    const persistedProofPath = path.join(sessionPath, 'browser', 'persisted-proof.webp');
    fs.writeFileSync(persistedProofPath, 'persisted-proof', 'utf-8');
    fs.writeFileSync(
      path.join(toolUsePath, '2026-08-31T12-00-02-000Z_task.json'),
      JSON.stringify({
        request: { toolName: 'p1_task', arguments: { action: 'complete' } },
        response: {
          success: true,
          _meta: {
            result: {
              status: 'completed',
              proof: { imageAssetUri: persistedProofPath },
            },
          },
        },
      }),
      'utf-8'
    );

    await expect(
      (service as any).resolveRecentPreviewFramePathFromToolUse(sessionPath)
    ).resolves.toBe(toExpectedHostFilePreviewUri(agentId, sessionId, persistedProofPath));
  });

  it('hydrates recent preview frame into fully loaded conversations', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-chat-history-'));
    const agentId = 'agent-test';
    const sessionId = 'session-full-conversation-preview';
    const sessionPath = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId);
    fs.mkdirSync(sessionPath, { recursive: true });
    fs.writeFileSync(sessionPath + '/agents.md', '- **Agent Name**: Test Agent\n', 'utf-8');
    fs.writeFileSync(
      path.join(sessionPath, 'session-config.json'),
      JSON.stringify({ providerSettings: { chatProvider: 'codex', chatModel: 'test' } }, null, 2),
      'utf-8'
    );

    const { ensureSessionTimeline, appendSessionTimelineEntry } =
      await import('./session-timeline-log');
    ensureSessionTimeline(sessionPath);
    appendSessionTimelineEntry(sessionPath, {
      role: 'user',
      content: 'show latest media',
      timestamp: '2026-03-11T12:00:00.000Z',
    });

    const previewFilePath = path.join(sessionPath, 'file-previews', 'latest-preview.jpg');
    fs.mkdirSync(path.dirname(previewFilePath), { recursive: true });
    fs.writeFileSync(previewFilePath, 'preview', 'utf-8');

    const service = await createService(tmpRoot, {
      getStreamState: () => ({
        'stream-1': {
          streamId: 'stream-1',
          appId: 'file',
          appName: 'File',
          frames: [{ type: 'visual', path: previewFilePath, timestamp: Date.now() }],
        },
      }),
    });

    const conversation = await service.getConversationById(sessionId, agentId);

    expect((conversation?.sessionContext as any)?.recentPreviewFramePath).toBe(
      toExpectedHostFilePreviewUri(agentId, sessionId, previewFilePath)
    );
  });

  it('bounds live stream snapshot frames in fully loaded conversations', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-chat-history-'));
    const agentId = 'agent-test';
    const sessionId = 'session-bounded-live-stream-snapshot';
    const sessionPath = path.join(tmpRoot, 'sessions', sessionId);
    fs.mkdirSync(sessionPath, { recursive: true });
    fs.writeFileSync(sessionPath + '/agents.md', '- **Agent Name**: Test Agent\n', 'utf-8');
    fs.writeFileSync(
      path.join(sessionPath, 'session-config.json'),
      JSON.stringify(
        { agentId, providerSettings: { chatProvider: 'codex', chatModel: 'test' } },
        null,
        2
      ),
      'utf-8'
    );

    const { ensureSessionTimeline, appendSessionTimelineEntry } =
      await import('./session-timeline-log');
    ensureSessionTimeline(sessionPath);
    appendSessionTimelineEntry(sessionPath, {
      role: 'user',
      content: 'show latest media',
      timestamp: '2026-03-11T12:00:00.000Z',
    });

    const frames = Array.from({ length: 20 }, (_, index) => ({
      type: 'visual' as const,
      path: path.join(sessionPath, 'file-previews', `frame-${index}.jpg`),
      timestamp: index,
    }));
    const service = await createService(tmpRoot, {
      getStreamState: () => ({
        'stream-1': {
          streamId: 'stream-1',
          appId: 'file',
          appName: 'File',
          frames,
        },
      }),
    });

    const conversation = await service.getConversationById(sessionId, agentId);
    const snapshotFrames = conversation?.liveStreamSnapshots?.['stream-1']?.frames ?? [];

    expect(snapshotFrames).toHaveLength(12);
    expect(snapshotFrames.map(frame => frame.timestamp)).toEqual([
      8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19,
    ]);
  });

  it('normalizes external host-file preview frames into session-assets URLs', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-chat-history-'));
    const agentId = 'agent-test';
    const sessionId = 'session-host-file-preview';
    const sessionPath = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId);
    fs.mkdirSync(sessionPath, { recursive: true });
    fs.writeFileSync(sessionPath + '/agents.md', '- **Agent Name**: Test Agent\n', 'utf-8');
    fs.writeFileSync(
      path.join(sessionPath, 'session-config.json'),
      JSON.stringify({ providerSettings: { chatProvider: 'codex', chatModel: 'test' } }, null, 2),
      'utf-8'
    );

    const { ensureSessionTimeline, appendSessionTimelineEntry } =
      await import('./session-timeline-log');
    ensureSessionTimeline(sessionPath);
    appendSessionTimelineEntry(sessionPath, {
      role: 'user',
      content: 'show latest media',
      timestamp: '2026-03-11T12:00:00.000Z',
    });

    const hostFilePreviewPath = path.join(os.tmpdir(), 'aglit-external-preview.jpg');
    fs.writeFileSync(hostFilePreviewPath, 'preview', 'utf-8');

    const service = await createService(tmpRoot, {
      getStreamState: () => ({
        'stream-1': {
          streamId: 'stream-1',
          appId: 'file',
          appName: 'File',
          frames: [{ type: 'visual', path: hostFilePreviewPath, timestamp: Date.now() }],
        },
      }),
    });

    const result = await service.getRecentConversations({ agentId, limit: 10 });
    const conversation = result.conversations.find(item => item.id === sessionId);

    expect((conversation?.sessionContext as any)?.recentPreviewFramePath).toBe(
      toExpectedHostFilePreviewUri(agentId, sessionId, hostFilePreviewPath)
    );
  });

  it('normalizes absolute chat message attachment paths into host-file session asset URLs', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-chat-history-'));
    const agentId = 'agent-test';
    const sessionId = 'session-absolute-attachment';
    const sessionPath = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId);
    fs.mkdirSync(sessionPath, { recursive: true });
    fs.writeFileSync(sessionPath + '/agents.md', '- **Agent Name**: Test Agent\n', 'utf-8');
    fs.writeFileSync(
      path.join(sessionPath, 'session-config.json'),
      JSON.stringify({ providerSettings: { chatProvider: 'codex', chatModel: 'test' } }, null, 2),
      'utf-8'
    );

    const attachmentPath = path.join(os.tmpdir(), 'aglit-chat-attachment.jpg');
    fs.writeFileSync(attachmentPath, 'image', 'utf-8');

    const { ensureSessionTimeline, appendSessionTimelineEntry } =
      await import('./session-timeline-log');
    ensureSessionTimeline(sessionPath);
    appendSessionTimelineEntry(sessionPath, {
      role: 'user',
      content: 'edit this image',
      timestamp: '2026-03-11T12:00:00.000Z',
      metadata: {
        attachments: [
          {
            name: 'source.jpg',
            path: attachmentPath,
            mimeType: 'image/jpeg',
            size: 5,
          },
        ],
      },
    });

    const service = await createService(tmpRoot);
    const conversation = await service.getConversationById(sessionId, agentId);

    expect(conversation?.messages[0]?.attachments).toEqual([
      {
        name: 'source.jpg',
        mimeType: 'image/jpeg',
        size: 5,
        sessionAssetUri: toExpectedHostFilePreviewUri(agentId, sessionId, attachmentPath),
        relativePath: undefined,
        url: undefined,
      },
    ]);
  });

  it('lists registered agent-owned histories without requiring a legacy global copy', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-owned-recents-'));
    const service = await createService(tmpRoot);
    const { DefaultAgentService } = await import('../agent/default-agent-service');
    jest
      .spyOn(DefaultAgentService, 'getAllAgents')
      .mockReturnValue([{ id: 'registered-agent' }] as any);
    const { ensureSessionTimeline, appendSessionTimelineEntry } =
      await import('./session-timeline-log');
    for (const agentId of ['root-agent', 'registered-agent', 'retired-agent']) {
      const sessionPath = path.join(tmpRoot, 'agents', agentId, 'sessions', 'same-legacy-id');
      fs.mkdirSync(sessionPath, { recursive: true });
      fs.writeFileSync(
        path.join(sessionPath, 'session-config.json'),
        JSON.stringify({
          agentId,
          agentName: agentId,
          hiddenUntilUserMessage: false,
        })
      );
      ensureSessionTimeline(sessionPath);
      appendSessionTimelineEntry(sessionPath, {
        role: 'user',
        content: `Original ${agentId} request`,
        timestamp: '2026-09-11T12:00:00.000Z',
      });
    }
    const read = jest.spyOn(fs.promises, 'readdir');
    try {
      const result = await service.getRecentConversations({  limit: 10 });
      expect(result.conversations.map(chat => chat.agentId).sort()).toEqual([
        'registered-agent',
        'root-agent',
      ]);
      expect(read.mock.calls.some(call => String(call[0]).includes('retired-agent'))).toBe(false);
    } finally {
      read.mockRestore();
    }
  });

  it('does not walk leftover agents/*/sessions archives when listing recents', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-chat-history-'));
    const agentId = 'aglit-agle-agent';
    const sessionId = 'owned-recent-session';
    const ownedPath = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId);
    fs.mkdirSync(ownedPath, { recursive: true });
    fs.writeFileSync(
      path.join(ownedPath, 'session-config.json'),
      JSON.stringify({
        agentId,
        createdAt: '2026-09-04T20:00:00.000Z',
        updatedAt: '2026-09-04T20:00:00.000Z',
      }),
      'utf-8'
    );
    const { ensureSessionTimeline, appendSessionTimelineEntry } =
      await import('./session-timeline-log');
    ensureSessionTimeline(ownedPath);
    appendSessionTimelineEntry(ownedPath, {
      role: 'user',
      content: 'hello from owned session',
      timestamp: '2026-09-04T20:00:01.000Z',
    });

    const archiveAgent = 'terminal-profile';
    for (let index = 0; index < 400; index += 1) {
      const archivePath = path.join(
        tmpRoot,
        'agents',
        archiveAgent,
        'sessions',
        `archive-${String(index).padStart(3, '0')}`
      );
      fs.mkdirSync(archivePath, { recursive: true });
      fs.writeFileSync(
        path.join(archivePath, 'session-config.json'),
        JSON.stringify({ agentId: archiveAgent }),
        'utf-8'
      );
    }

    const readdirSpy = jest.spyOn(fs.promises, 'readdir');
    const service = await createService(tmpRoot);
    const startedAt = Date.now();
    const result = await service.getRecentConversations({ agentId, limit: 10 });
    const elapsedMs = Date.now() - startedAt;

    expect(result.conversations.map(item => item.id)).toContain(sessionId);
    expect(elapsedMs).toBeLessThan(1500);
    const archivedReads = readdirSpy.mock.calls.filter(call =>
      String(call[0]).includes(`${path.sep}${archiveAgent}${path.sep}sessions`)
    );
    expect(archivedReads).toEqual([]);
    readdirSpy.mockRestore();
  });
});
