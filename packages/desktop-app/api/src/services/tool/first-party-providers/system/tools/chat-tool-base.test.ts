/// <reference types="jest" />

jest.mock('../../../../chat/chat-orchestrator-service', () => ({
  invokeSession: jest.fn().mockResolvedValue(true),
  ChatOrchestratorService: class {},
}));

const mockLoadConversationHistory = jest.fn();
jest.mock('./chat-history-service', () => ({
  loadConversationHistory: (...args: unknown[]) => mockLoadConversationHistory(...args),
  formatConversationHistory: jest.fn().mockReturnValue(''),
}));

const mockReadAllSessionTimelineEntries = jest.fn();
jest.mock('../../../../chat/session-timeline-log', () => ({
  appendSessionTimelineEntry: jest.fn(),
  readAllSessionTimelineEntries: (...args: unknown[]) => mockReadAllSessionTimelineEntries(...args),
}));

jest.mock('tsyringe', () => ({
  container: {
    resolve: jest.fn(() => ({})),
  },
  singleton: () => (target: unknown) => target,
  injectable: () => (target: unknown) => target,
  inject: () => () => undefined,
}));

jest.mock('../../../../live-stream/live-stream-controller-service', () => ({
  LiveStreamControllerService: class {},
}));

import { ChatInvocationTool } from './chat-tool-base';

class TestChatInvocationTool extends ChatInvocationTool {
  constructor() {
    super({} as never, {} as never, {} as never);
  }

  public async invokeProviderForTest(params: {
    agentId: string;
    sessionId: string;
    sessionPath: string;
    prompt: string;
    provider: any;
    agentConfig?: any;
    imageAttachment?: {
      path: string;
      mimeType: string;
    };
  }): Promise<string> {
    return this.invokeProvider(params);
  }
}

describe('ChatInvocationTool.invokeProvider', () => {
  beforeEach(() => {
    mockLoadConversationHistory.mockReset();
    mockReadAllSessionTimelineEntries.mockReset();
  });

  it('returns the latest assistant message when present', async () => {
    mockLoadConversationHistory.mockReturnValue([{ role: 'assistant', content: 'ASSISTANT_OK' }]);
    mockReadAllSessionTimelineEntries.mockReturnValue([]);

    const tool = new TestChatInvocationTool();
    await expect(
      tool.invokeProviderForTest({
        agentId: 'agent',
        sessionId: 'session',
        sessionPath: '/tmp/session',
        prompt: 'test',
        provider: 'codex',
      })
    ).resolves.toBe('ASSISTANT_OK');
  });

  it('falls back to p1_system respond_to_user finalMessage when no assistant message is persisted', async () => {
    mockLoadConversationHistory.mockReturnValue([]);
    mockReadAllSessionTimelineEntries.mockReturnValue([
      {
        role: 'tool',
        timestamp: new Date().toISOString(),
        sequence: 1,
        tool_name: 'p1_system',
        arguments: {
          action: 'respond_to_user',
          finalMessage: 'MANUAL_OK',
        },
      },
    ]);

    const tool = new TestChatInvocationTool();
    await expect(
      tool.invokeProviderForTest({
        agentId: 'agent',
        sessionId: 'session',
        sessionPath: '/tmp/session',
        prompt: 'test',
        provider: 'codex',
      })
    ).resolves.toBe('MANUAL_OK');
  });
});
