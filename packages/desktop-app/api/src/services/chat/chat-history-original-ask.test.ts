/// <reference types="jest" />
/** @jest-environment node */

import 'reflect-metadata';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ReadableStream, TransformStream } from 'stream/web';
import { MessageChannel, MessagePort } from 'worker_threads';

const testGlobals = globalThis as any;
testGlobals.ReadableStream ??= ReadableStream;
testGlobals.TransformStream ??= TransformStream;
testGlobals.MessageChannel ??= MessageChannel;
testGlobals.MessagePort ??= MessagePort;

const createService = async (tmpRoot: string) => {
  jest.resetModules();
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
    put: async () => undefined,
  } as any;
  const liveStreamController = { getStreamState: () => ({}) } as any;
  const pausedToolService = { getSessionPausedAction: () => null } as any;
  const taskService = {
    syncChatSessionTaskMetadata: jest.fn().mockResolvedValue(null),
    applyChatSessionTaskLifecycleEvent: jest.fn().mockResolvedValue(null),
  } as any;
  return new ChatHistoryService(
    storageManager,
    liveStreamController,
    pausedToolService,
    taskService as any
  );
};

describe('original user ask hydration', () => {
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
      userMessages.some(message => String(message.content).includes('Continue from where you left off'))
    ).toBe(true);
  }, 30000);
});
