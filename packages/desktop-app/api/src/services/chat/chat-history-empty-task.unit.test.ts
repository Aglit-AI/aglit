import 'reflect-metadata';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { deserialize, serialize } from 'node:v8';

// jsdom lacks the Node structuredClone used by lightweight tool projections.
const originalStructuredClone = globalThis.structuredClone;
beforeAll(() => {
  globalThis.structuredClone ??= value => deserialize(serialize(value));
});
afterAll(() => {
  globalThis.structuredClone = originalStructuredClone;
});

// History hydration needs session files, not provider dispatch or background services.
jest.mock('../agent/default-agent-service', () => ({
  DefaultAgentService: { getAgentById: () => null, getAllAgents: () => [] },
}));
jest.mock('../agent/paused-tool-service', () => ({
  PausedToolService: class {},
}));
jest.mock('../task/task-service', () => ({ TaskService: class {} }));
jest.mock('../core/file-storage-manager', () => ({
  FileStorageManager: class {},
}));
jest.mock('../core/warm-session-manager', () => ({
  WarmSessionManager: class {},
}));
jest.mock('../core/performance-metrics-service', () => ({
  PerformanceMetricsService: class {},
}));
jest.mock('../remote/remote-access-service', () => ({
  getManagedRemoteAccessDeviceOverrides: () => ({}),
}));
jest.mock('./chat-orchestrator-service', () => ({
  emitEventToSession: jest.fn(),
  isSessionActive: () => false,
  wasSessionFinalized: () => false,
}));

import { ChatHistoryService } from './chat-history-service';
import { ensureSessionTimeline, appendSessionTimelineEntry } from './session-timeline-log';

it('keeps persisted task lifecycle cards in the newest bounded conversation window', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-task-card-history-'));
  try {
    const agentId = 'agent-test';
    const sessionId = 'stopped-chat';
    const sessionPath = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId);
    fs.mkdirSync(sessionPath, { recursive: true });
    fs.writeFileSync(
      path.join(sessionPath, 'session-config.json'),
      JSON.stringify({ agentId, sessionId, taskId: 'task' })
    );
    appendSessionTimelineEntry(sessionPath, {
      role: 'user',
      content: 'Work on this task.',
      timestamp: '2026-10-07T17:00:00.000Z',
    });
    appendSessionTimelineEntry(sessionPath, {
      role: 'system',
      content: 'User paused this task',
      timestamp: '2026-10-07T17:01:00.000Z',
      metadata: {
        source: 'task_lifecycle',
        messageType: 'message',
        taskLifecycle: {
          eventId: 'stop',
          action: 'paused',
          actorLabel: 'User',
          taskId: 'task',
        },
      },
    });
    appendSessionTimelineEntry(sessionPath, {
      role: 'system',
      content: 'Internal context',
      timestamp: '2026-10-07T17:02:00.000Z',
    });
    const service = new ChatHistoryService(
      {
        userDataPath: tmpRoot,
        getFullFilePath: (parts: string[]) => path.join(tmpRoot, ...parts),
        get: async () => null,
        put: async () => undefined,
      } as any,
      {
        getStreamState: () => ({}),
        getStreamStateAsync: async () => ({}),
      } as any,
      {
        getSessionPausedAction: () => null,
        getSessionPendingApprovals: () => [],
      } as any,
      { getTask: async () => null } as any
    );
    const conversation = await service.getConversationById(sessionId, agentId, {
      messageLimit: 1,
      includeToolExecutions: false,
    });
    expect(conversation?.messages).toEqual([
      expect.objectContaining({ role: 'user' }), // The original ask is pinned on the first page.
      expect.objectContaining({
        role: 'system',
        content: 'User paused this task',
        metadata: expect.objectContaining({ source: 'task_lifecycle' }),
      }),
    ]);
    expect(conversation?.sessionContext?.hasOlderMessages).toBe(true);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

it('keeps a delivered message card when later tools push its execution outside the tool window', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-send-card-history-'));
  try {
    const agentId = 'agent-test';
    const sessionId = 'send-chat';
    const sessionPath = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId);
    fs.mkdirSync(sessionPath, { recursive: true });
    fs.writeFileSync(
      path.join(sessionPath, 'session-config.json'),
      JSON.stringify({ agentId, sessionId, taskId: 'task' })
    );
    appendSessionTimelineEntry(sessionPath, {
      role: 'user',
      content: 'Send the update.',
      timestamp: '2026-10-07T17:00:00.000Z',
    });
    appendSessionTimelineEntry(sessionPath, {
      role: 'tool',
      tool_name: 'p1_employee',
      tool_use_id: 'send-one',
      content: 'delivered',
      timestamp: '2026-10-07T17:01:00.000Z',
      arguments: { action: 'continue' },
      metadata: {
        isExecuting: false,
        taskMessage: {
          senderName: 'Agle',
          destinationLabel: 'AGLI-21',
          message: 'Please review.',
        },
      },
    });
    for (let index = 0; index < 12; index++)
      appendSessionTimelineEntry(sessionPath, {
        role: 'tool',
        tool_name: 'p1_file',
        tool_use_id: `read-${index}`,
        content: 'read',
        timestamp: `2026-10-07T17:02:${String(index).padStart(2, '0')}.000Z`,
        arguments: { action: 'view' },
        metadata: { isExecuting: false },
      });
    const service = new ChatHistoryService(
      {
        userDataPath: tmpRoot,
        getFullFilePath: (parts: string[]) => path.join(tmpRoot, ...parts),
        get: async () => null,
        put: async () => undefined,
      } as any,
      {
        getStreamState: () => ({}),
        getStreamStateAsync: async () => ({}),
      } as any,
      {
        getSessionPausedAction: () => null,
        getSessionPendingApprovals: () => [],
      } as any,
      { getTask: async () => null } as any
    );
    const conversation = await service.getConversationById(sessionId, agentId, {
      messageLimit: 2,
      toolExecutionLimit: 8,
      includeFullToolData: false,
    });
    expect(conversation?.messages).toEqual([
      expect.objectContaining({ role: 'user' }),
      expect.objectContaining({
        role: 'system',
        toolUseId: 'send-one',
        metadata: expect.objectContaining({ source: 'task_message' }),
      }),
    ]);
    expect(conversation?.toolExecutions).toHaveLength(8);
    expect(conversation?.toolExecutions.some(tool => tool.id === 'send-one')).toBe(false);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

it('opens an empty task project chat while leaving unrelated empty sessions absent', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-empty-task-chat-'));
  try {
    const agentId = 'agent-test';
    for (const [sessionId, taskId] of [
      ['project-chat', 'project-task'],
      ['unrelated-chat', undefined],
    ]) {
      const sessionPath = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId!);
      fs.mkdirSync(sessionPath, { recursive: true });
      fs.writeFileSync(
        path.join(sessionPath, 'session-config.json'),
        JSON.stringify({
          agentId,
          sessionId,
          taskId,
          title: 'Notification center',
        })
      );
      ensureSessionTimeline(sessionPath);
    }
    const service = new ChatHistoryService(
      {
        userDataPath: tmpRoot,
        getFullFilePath: (parts: string[]) => path.join(tmpRoot, ...parts),
        get: async () => null,
        put: async () => undefined,
      } as any,
      {
        getStreamState: () => ({}),
        getStreamStateAsync: async () => ({}),
      } as any,
      {
        getSessionPausedAction: () => null,
        getSessionPendingApprovals: () => [],
      } as any,
      { getTask: async () => null } as any
    );
    expect(await service.getConversationById('project-chat', agentId)).toMatchObject({
      id: 'project-chat',
      sessionContext: { taskId: 'project-task' },
      messages: [],
      toolExecutions: [],
    });
    expect(await service.getConversationById('unrelated-chat', agentId)).toBeNull();
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
