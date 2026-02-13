/// <reference types="jest" />
/** @jest-environment node */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const createService = async (tmpRoot: string) => {
  jest.resetModules();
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
    getFullFilePath(parts: string[]) {
      return path.join(tmpRoot, ...parts);
    },
  } as any;
  const liveStreamController = { getStreamState: () => ({}) } as any;
  return new ChatHistoryService(storageManager, liveStreamController);
};

describe('ChatHistoryService', () => {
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

    const conversationLogPath = path.join(sessionPath, 'conversation.jsonl');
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
    fs.writeFileSync(
      conversationLogPath,
      `${JSON.stringify(toolStart)}\n${JSON.stringify(toolDone)}\n`,
      'utf-8'
    );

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

  it('includes resume_user_message in LLM context by default', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-chat-history-'));
    const agentId = 'agent-test';
    const sessionId = 'session-resume-message';
    const sessionPath = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId);
    fs.mkdirSync(sessionPath, { recursive: true });

    const service = await createService(tmpRoot);
    await service.logUserMessage(sessionId, agentId, {
      content: 'Please continue with the bug fixes.',
      timestamp: new Date('2026-02-13T03:00:00.000Z'),
      metadata: { source: 'resume_user_message' },
    });

    const conversationLogPath = path.join(sessionPath, 'conversation.jsonl');
    const lines = fs.readFileSync(conversationLogPath, 'utf-8').split('\n').filter(Boolean);
    const lastEntry = JSON.parse(lines[lines.length - 1]) as {
      role?: string;
      metadata?: { source?: string; excludeFromLLM?: boolean };
    };

    expect(lastEntry.role).toBe('user');
    expect(lastEntry.metadata?.source).toBe('resume_user_message');
    expect(lastEntry.metadata?.excludeFromLLM).toBe(false);
  });
});
