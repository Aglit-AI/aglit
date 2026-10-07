/// <reference types="jest" />
/** @jest-environment node */

import 'reflect-metadata';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ReadableStream, TransformStream } from 'stream/web';
import { MessageChannel, MessagePort } from 'worker_threads';
import { deserialize, serialize } from 'v8';

const testGlobals = globalThis as any;
testGlobals.ReadableStream ??= ReadableStream;
testGlobals.TransformStream ??= TransformStream;
testGlobals.MessageChannel ??= MessageChannel;
testGlobals.MessagePort ??= MessagePort;
testGlobals.structuredClone ??= (value: unknown) => deserialize(serialize(value));

const createService = async (
  tmpRoot: string,
  taskServiceOverrides: Record<string, unknown> = {},
  titleOnly = false
) => {
  jest.resetModules();
  if (titleOnly) {
    jest.doMock('./chat-orchestrator-service', () => ({
      emitEventToSession: jest.fn(),
      isSessionActive: () => false,
      wasSessionFinalized: () => false,
    }));
    jest.doMock('../agent/paused-tool-service', () => ({ PausedToolService: class {} }));
    jest.doMock('../task/task-service', () => ({ TaskService: class {} }));
    jest.doMock('../core/file-storage-manager', () => ({ FileStorageManager: class {} }));
    jest.doMock('../remote/remote-access-service', () => ({
      getManagedRemoteAccessDeviceOverrides: () => ({}),
    }));
  }
  jest.doMock('../agent/default-agent-service', () => ({
    DefaultAgentService: {
      getAgentById: () => null,
      getAllAgents: () => [],
    },
  }));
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
    list: async () => [],
    put: async () => undefined,
  } as any;
  const liveStreamController = {
    getStreamState: () => ({}),
    getStreamStateAsync: async () => ({}),
  } as any;
  const pausedToolService = {
    getSessionPausedAction: () => null,
    getSessionPendingApprovals: () => [],
  } as any;
  const taskService = {
    syncChatSessionTaskMetadata: jest.fn().mockResolvedValue(null),
    applyChatSessionTaskLifecycleEvent: jest.fn().mockResolvedValue(null),
    getTask: jest.fn().mockResolvedValue(null),
    ...taskServiceOverrides,
  } as any;
  return new ChatHistoryService(
    storageManager,
    liveStreamController,
    pausedToolService,
    taskService as any
  );
};

describe('original user ask hydration', () => {
  afterEach(() => {
    jest.dontMock('./chat-orchestrator-service');
    jest.dontMock('../agent/paused-tool-service');
    jest.dontMock('../task/task-service');
    jest.dontMock('../core/file-storage-manager');
    jest.dontMock('../remote/remote-access-service');
  });

  it('preserves the original title across automatic resumed turns and permits an explicit rename', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-resume-title-'));
    try {
      const agentId = 'agent';
      const sessionId = 'session-resume-title';
      const sessionPath = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId);
      fs.mkdirSync(sessionPath, { recursive: true });
      fs.writeFileSync(path.join(sessionPath, 'session-config.json'), JSON.stringify({ agentId }));
      const service = await createService(tmpRoot, {}, true);
      const { updateSessionTitle } = await import('./chat-history-service');
      expect(await updateSessionTitle(sessionPath, 'Investigate stopped sessions')).toBe(
        'Investigate stopped sessions'
      );
      expect(await updateSessionTitle(sessionPath, 'Rejected by user')).toBe(
        'Investigate stopped sessions'
      );
      expect(await updateSessionTitle(sessionPath, 'A new follow-up')).toBe(
        'Investigate stopped sessions'
      );
      expect(
        JSON.parse(fs.readFileSync(path.join(sessionPath, 'session-config.json'), 'utf-8')).title
      ).toBe('Investigate stopped sessions');
      expect(await service.updateSessionTitle(agentId, sessionId, 'User renamed objective')).toBe(
        'User renamed objective'
      );
      expect(await updateSessionTitle(sessionPath, 'Another automatic title')).toBe(
        'User renamed objective'
      );
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  }, 30000);

  it('keeps the first objective when an untitled legacy session resumes with a later task-title message', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-legacy-resume-title-'));
    try {
      const agentId = 'agent';
      const sessionId = 'session-legacy-resume-title';
      const sessionPath = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId);
      fs.mkdirSync(sessionPath, { recursive: true });
      fs.writeFileSync(path.join(sessionPath, 'session-config.json'), JSON.stringify({ agentId }));
      const { ensureSessionTimeline, appendSessionTimelineEntry } =
        await import('./session-timeline-log');
      ensureSessionTimeline(sessionPath);
      for (const [index, content] of [
        'Investigate stopped sessions',
        'Continue this existing conversation.',
        'Task title: A later follow-up',
      ].entries()) {
        appendSessionTimelineEntry(sessionPath, {
          role: 'user',
          content,
          timestamp: new Date(1_790_000_000_000 + index).toISOString(),
        });
      }
      const service = await createService(tmpRoot, {}, true);
      const conversation = await service.getConversationById(sessionId, agentId, {
        includeMessages: true,
        includeToolExecutions: false,
      });
      expect(conversation?.title).toBe('Investigate stopped sessions');
      const summary = await (service as any).scanConversationLogLight(sessionPath);
      expect(summary.taskTitle).toBeFalsy();
      expect(summary.firstUserMessage).toBe('Investigate stopped sessions');
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  }, 30000);
  it.each([
    { content: 'Rejected by user', metadata: {} },
    {
      content: 'Task title: Cancel this deployment',
      metadata: { source: 'tool_rejection_reason' },
    },
  ])(
    'keeps approval rejection out of the conversation title: $content',
    async rejection => {
      const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-rejection-title-'));
      try {
        const agentId = 'agent';
        const sessionId = 'session-rejection-title';
        const sessionPath = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId);
        fs.mkdirSync(sessionPath, { recursive: true });
        fs.writeFileSync(
          path.join(sessionPath, 'session-config.json'),
          JSON.stringify({ agentId })
        );
        const { ensureSessionTimeline, appendSessionTimelineEntry } =
          await import('./session-timeline-log');
        ensureSessionTimeline(sessionPath);
        for (const [index, message] of [
          { content: 'Continue this existing conversation.', metadata: {} },
          rejection,
          { content: 'Fix stopped chat states', metadata: {} },
        ].entries()) {
          appendSessionTimelineEntry(sessionPath, {
            role: 'user',
            ...message,
            timestamp: new Date(1_790_000_000_000 + index).toISOString(),
          });
        }
        const service = await createService(tmpRoot, {}, true);
        const conversation = await service.getConversationById(sessionId, agentId, {
          includeMessages: true,
          includeToolExecutions: false,
        });
        expect(conversation?.title).toBe('Fix stopped chat states');
        const summary = await (service as any).scanConversationLogLight(sessionPath);
        expect(summary.firstUserMessage).toBe('Fix stopped chat states');
        expect(conversation?.messages?.some(message => message.content === rejection.content)).toBe(
          true
        );
      } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
      }
    },
    30000
  );

  it('preserves a hidden task launch author without exposing internal metadata', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-chat-author-'));
    try {
      const agentId = 'aglit-agle-agent';
      const sessionId = 'session-attributed-original-ask';
      const sessionPath = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId);
      fs.mkdirSync(sessionPath, { recursive: true });
      fs.writeFileSync(
        path.join(sessionPath, 'session-config.json'),
        JSON.stringify({ agentId, requestedByEmail: 'requester@example.com' })
      );
      const { ensureSessionTimeline, appendSessionTimelineEntry } =
        await import('./session-timeline-log');
      ensureSessionTimeline(sessionPath);
      const author = {
        kind: 'agent',
        id: 'aglit-mike-agent',
        displayName: 'Mike',
        role: 'manager',
      };
      appendSessionTimelineEntry(sessionPath, {
        role: 'user',
        content: 'User Request:\nCheck the assigned chat.\n\nRespond with the result.',
        timestamp: '2026-09-09T17:28:32.217Z',
        hiddenFromConversation: true,
        metadata: {
          hiddenFromConversation: true,
          source: 'p1_chat',
          author,
          internalOnly: 'must not be projected',
        },
      });
      const service = await createService(tmpRoot);
      const conversation = await service.getConversationById(sessionId, agentId, {
        includeMessages: true,
        includeToolExecutions: false,
        messageLimit: 10,
      });
      const request = conversation?.messages?.find(message => message.role === 'user');
      expect(request?.content).toContain('Check the assigned chat.');
      expect(request?.metadata).toEqual({ source: 'display_user_request', author });
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  }, 30000);

  it('hydrates requestedByEmail from the linked task when session config omits it', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-chat-requester-'));
    try {
      const agentId = 'aglit-eglit-agent';
      const sessionId = 'session-task-requester';
      const sessionPath = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId);
      fs.mkdirSync(sessionPath, { recursive: true });
      fs.writeFileSync(
        path.join(sessionPath, 'session-config.json'),
        JSON.stringify({ agentId, taskId: 'et-task-requester' })
      );
      const { ensureSessionTimeline, appendSessionTimelineEntry } =
        await import('./session-timeline-log');
      ensureSessionTimeline(sessionPath);
      appendSessionTimelineEntry(sessionPath, {
        role: 'user',
        content: 'User Request:\nLabel my messages with my name.',
        timestamp: '2026-09-09T17:28:32.217Z',
        hiddenFromConversation: true,
        metadata: { hiddenFromConversation: true, source: 'p1_chat' },
      });
      const service = await createService(tmpRoot, {
        getTask: jest.fn().mockResolvedValue({
          id: 'et-task-requester',
          name: 'Match task tool previews',
          requestedByEmail: 'Allen@Aglit.AI',
        }),
      });
      const conversation = await service.getConversationById(sessionId, agentId, {
        includeMessages: true,
        includeToolExecutions: false,
        messageLimit: 10,
      });
      expect(conversation?.sessionContext?.requestedByEmail).toBe('allen@aglit.ai');
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  }, 30000);

  it('keeps the original user ask on the first page when later follow-ups fill the window', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-chat-history-'));
    const agentId = 'aglit-agle-agent';
    const sessionId = 'session-original-ask';
    const sessionPath = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId);

    fs.mkdirSync(sessionPath, { recursive: true });
    fs.writeFileSync(
      path.join(sessionPath, 'session-config.json'),
      JSON.stringify(
        {
          agentId,
          providerSettings: { chatProvider: 'grok', chatModel: 'grok-4.6' },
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
      content:
        'agle-2117 was complaining about truncated tools. can you debug? navigation should definutley not truncate yab id...',
      timestamp: '2026-09-03T07:13:56.094Z',
    });
    for (let index = 0; index < 8; index += 1) {
      appendSessionTimelineEntry(sessionPath, {
        role: 'assistant',
        content: `Thought ${index}`,
        timestamp: `2026-09-03T07:14:${String(index).padStart(2, '0')}.000Z`,
        metadata: { messageType: 'thought' },
      });
    }
    appendSessionTimelineEntry(sessionPath, {
      role: 'user',
      content: 'Continue from where you left off.',
      timestamp: '2026-09-03T20:09:46.099Z',
    });
    appendSessionTimelineEntry(sessionPath, {
      role: 'assistant',
      content: 'Working on the follow-up.',
      timestamp: '2026-09-03T20:09:47.000Z',
      metadata: { messageType: 'message' },
    });

    const service = await createService(tmpRoot);
    const conversation = await service.getConversationById(sessionId, agentId, {
      includeMessages: true,
      includeToolExecutions: false,
      messageLimit: 3,
      messageOffset: 0,
    });

    const userMessages = (conversation?.messages ?? []).filter(message => message.role === 'user');
    expect(userMessages[0]?.content).toContain('navigation should definutley not truncate yab id');
    expect(
      userMessages.some(message =>
        String(message.content).includes('Continue from where you left off')
      )
    ).toBe(true);
  }, 30000);

  it('keeps the original user ask after grouped newest-page projection', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-chat-history-'));
    const agentId = 'aglit-agle-agent';
    const sessionId = 'session-grouped-original-ask';
    const agentSessionPath = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId);
    const canonicalSessionPath = path.join(tmpRoot, 'sessions', sessionId);

    fs.mkdirSync(agentSessionPath, { recursive: true });
    fs.mkdirSync(canonicalSessionPath, { recursive: true });
    const sessionConfig = JSON.stringify(
      { agentId, providerSettings: { chatProvider: 'grok', chatModel: 'grok-4.6' } },
      null,
      2
    );
    fs.writeFileSync(path.join(agentSessionPath, 'session-config.json'), sessionConfig, 'utf-8');
    fs.writeFileSync(
      path.join(canonicalSessionPath, 'session-config.json'),
      sessionConfig,
      'utf-8'
    );

    const { ensureSessionTimeline, appendSessionTimelineEntry } =
      await import('./session-timeline-log');
    ensureSessionTimeline(agentSessionPath);
    ensureSessionTimeline(canonicalSessionPath);
    appendSessionTimelineEntry(agentSessionPath, {
      role: 'user',
      content: 'Original AGLE-2140 request that should remain visible.',
      timestamp: '2026-09-04T00:48:00.000Z',
    });
    for (let index = 0; index < 40; index += 1) {
      appendSessionTimelineEntry(agentSessionPath, {
        role: 'assistant',
        content: `Thought ${index}`,
        timestamp: `2026-09-04T01:${String(index).padStart(2, '0')}:00.000Z`,
        metadata: { messageType: 'thought' },
      });
    }
    appendSessionTimelineEntry(canonicalSessionPath, {
      role: 'user',
      content: 'Continue from where you left off.',
      timestamp: '2026-09-04T10:09:46.000Z',
    });
    appendSessionTimelineEntry(canonicalSessionPath, {
      role: 'assistant',
      content: 'Working on the follow-up.',
      timestamp: '2026-09-04T10:09:47.000Z',
      metadata: { messageType: 'message' },
    });

    const service = await createService(tmpRoot);
    const conversation = await service.getConversationById(sessionId, agentId, {
      includeMessages: true,
      includeToolExecutions: false,
      messageLimit: 5,
      messageOffset: 0,
    });

    const userMessages = (conversation?.messages ?? []).filter(message => message.role === 'user');
    expect(userMessages[0]?.content).toContain(
      'Original AGLE-2140 request that should remain visible.'
    );
    expect(
      conversation?.messages?.some(message => String(message.content).startsWith('Thought '))
    ).toBe(false);
    expect(conversation?.sessionContext?.hasOlderMessages).toBe(false);
  }, 90000);

  it('pages user/reply cards without pulling thought or tool history', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-chat-history-'));
    const agentId = 'aglit-agle-agent';
    const sessionId = 'session-primary-cards-only';
    const sessionPath = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId);

    fs.mkdirSync(sessionPath, { recursive: true });
    fs.writeFileSync(
      path.join(sessionPath, 'session-config.json'),
      JSON.stringify(
        { agentId, providerSettings: { chatProvider: 'grok', chatModel: 'grok-4.6' } },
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
      content: 'Please finish the rollout.',
      timestamp: '2026-09-04T12:00:00.000Z',
    });
    for (let index = 0; index < 40; index += 1) {
      appendSessionTimelineEntry(sessionPath, {
        role: 'assistant',
        content: `Thought ${index}`,
        timestamp: `2026-09-04T12:01:${String(index).padStart(2, '0')}.000Z`,
        metadata: { messageType: 'thought' },
      });
      appendSessionTimelineEntry(sessionPath, {
        role: 'tool',
        tool_name: 'p1_terminal',
        tool_use_id: `tool-${index}`,
        content: 'ok',
        timestamp: `2026-09-04T12:01:${String(index).padStart(2, '0')}.500Z`,
        arguments: { action: 'view' },
        metadata: { displayName: 'Terminal' },
      } as any);
    }
    appendSessionTimelineEntry(sessionPath, {
      role: 'assistant',
      content: '✅ Ship the managed rollout\nBundle is live on canary.',
      timestamp: '2026-09-04T12:02:00.000Z',
      metadata: {
        messageType: 'message',
        source: 'todo_completed',
        fromTodoCompletedTool: true,
      },
    });
    appendSessionTimelineEntry(sessionPath, {
      role: 'tool',
      tool_name: 'p1_system',
      tool_use_id: 'respond-final',
      content: 'OK',
      timestamp: '2026-09-04T12:02:01.000Z',
      hiddenFromConversation: true,
      metadata: { hiddenFromConversation: true, isExecuting: false },
      arguments: {
        action: 'respond_to_user',
        finalMessage: 'The rollout is complete.',
      },
    } as any);

    const service = await createService(tmpRoot);
    const conversation = await service.getConversationById(sessionId, agentId, {
      includeMessages: true,
      includeToolExecutions: false,
      messageLimit: 10,
      messageOffset: 0,
    });

    expect((conversation?.messages ?? []).map(message => message.content)).toEqual([
      'Please finish the rollout.',
      '✅ Ship the managed rollout\nBundle is live on canary.',
      'The rollout is complete.',
    ]);
    expect(conversation?.toolExecutions).toEqual([]);
    expect(conversation?.sessionContext?.hasOlderMessages).toBe(false);
    expect(conversation?.sessionContext?.hasOlderToolExecutions).toBe(true);
    expect(conversation?.sessionContext?.totalToolCalls).toBeGreaterThan(0);
    expect(conversation?.sessionContext?.nextToolExecutionOffset).toBe(0);
  }, 30000);
});
