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

const mockReadRecentSessionTimelineEntries = jest.fn();
jest.mock('../../../../chat/session-timeline-log', () => ({
  appendSessionTimelineEntry: jest.fn(),
  readRecentSessionTimelineEntries: (...args: unknown[]) =>
    mockReadRecentSessionTimelineEntries(...args),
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

import { PathManager } from '../../../../../utils/path-manager';
import { ChatInvocationTool, resolveChatAttachmentInputPath } from './chat-tool-base';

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

describe('resolveChatAttachmentInputPath', () => {
  it('resolves agent-scoped session assets without losing their scope', () => {
    expect(
      resolveChatAttachmentInputPath(
        '/session-assets/agent-one/session-one/proofs/visual%20context.png'
      )
    ).toBe(
      path.join(
        PathManager.getUserDataPath(),
        'agents',
        'agent-one',
        'sessions',
        'session-one',
        'proofs',
        'visual context.png'
      )
    );
  });

  it('resolves legacy global session assets', () => {
    expect(
      resolveChatAttachmentInputPath(
        '/session-assets/sessions/session-one/proofs/visual-context.png'
      )
    ).toBe(
      path.join(
        PathManager.getUserDataPath(),
        'sessions',
        'session-one',
        'proofs',
        'visual-context.png'
      )
    );
  });

  it('rejects encoded traversal outside the scoped session', () => {
    expect(() =>
      resolveChatAttachmentInputPath(
        '/session-assets/agent-one/session-one/proofs/%2E%2E/secret.png'
      )
    ).toThrow('invalid segment');
  });
});

describe('ChatInvocationTool.invokeProvider', () => {
  beforeEach(() => {
    mockLoadConversationHistory.mockReset();
    mockReadRecentSessionTimelineEntries.mockReset();
  });

  it('returns the latest assistant message when present', async () => {
    mockLoadConversationHistory.mockReturnValue([{ role: 'assistant', content: 'ASSISTANT_OK' }]);
    mockReadRecentSessionTimelineEntries.mockReturnValue([]);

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
    mockReadRecentSessionTimelineEntries.mockReturnValue([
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
