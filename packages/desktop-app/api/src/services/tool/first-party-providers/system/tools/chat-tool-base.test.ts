/// <reference types="jest" />

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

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

  public async processAttachmentsForTest(attachments: any[], sessionPath: string) {
    return this.processAttachments(attachments, sessionPath);
  }

  public buildAttachmentSectionForTest(attachments: any[]) {
    return this.buildAttachmentSection(attachments);
  }

  public getFirstImageAttachmentForTest(attachments: any[]) {
    return this.getFirstImageAttachment(attachments);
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

  it('describes binary attachments by file path instead of embedding base64', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-chat-tool-'));
    const imagePath = path.join(tmpRoot, 'source.jpg');
    fs.writeFileSync(imagePath, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));

    const tool = new TestChatInvocationTool();
    const attachments = await tool.processAttachmentsForTest(
      [{ path: imagePath, label: 'source.jpg', mimeType: 'image/jpeg' }],
      tmpRoot
    );
    const section = tool.buildAttachmentSectionForTest(attachments).join('\n');

    expect(section).toContain(`Local file path: ${imagePath}`);
    expect(section).not.toContain('Base64 Data:');
    expect(tool.getFirstImageAttachmentForTest(attachments)).toEqual({
      path: imagePath,
      mimeType: 'image/jpeg',
    });
  });
});
