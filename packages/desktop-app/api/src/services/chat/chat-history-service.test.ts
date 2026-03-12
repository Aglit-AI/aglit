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
    const { ensureSessionTimeline, appendSessionTimelineEntry } = await import('./session-timeline-log');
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

    const { readAllSessionTimelineEntries } = await import('./session-timeline-log');
    const entries = readAllSessionTimelineEntries(sessionPath);
    const lastEntry = entries[entries.length - 1] as {
      role?: string;
      metadata?: { source?: string; excludeFromLLM?: boolean };
    };

    expect(lastEntry.role).toBe('user');
    expect(lastEntry.metadata?.source).toBe('resume_user_message');
    expect(lastEntry.metadata?.excludeFromLLM).toBe(false);
  });

  it('excludes recent sessions that only have lastDialogContent and hidden timeline entries', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-chat-history-'));
    const agentId = 'agent-test';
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

    const { ensureSessionTimeline, appendSessionTimelineEntry } = await import('./session-timeline-log');
    ensureSessionTimeline(sessionPath);
    appendSessionTimelineEntry(sessionPath, {
      role: 'tool',
      tool_name: 'p1_todo',
      tool_use_id: 'tool-hidden',
      content: 'Todo List:\n(No todos matching filter)',
      arguments: { action: 'view' },
      is_error: false,
      timestamp: '2026-03-09T23:04:12.839Z',
      hiddenFromConversation: true,
      metadata: {
        hiddenFromConversation: true,
        isExecuting: false,
      },
    });

    const service = await createService(tmpRoot);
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

    const { ensureSessionTimeline, appendSessionTimelineEntry } = await import('./session-timeline-log');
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
      hiddenFromConversation: true,
      metadata: { hiddenFromConversation: true, isExecuting: false },
    });

    const service = await createService(tmpRoot);
    const result = await service.getRecentConversations({ agentId, limit: 10 });

    expect(result.conversations.map(conversation => conversation.id)).toContain(sessionId);
  });

  it('returns hasMore=true when more sessions exist beyond the page limit', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-chat-history-'));
    const agentId = 'agent-test';
    const { ensureSessionTimeline, appendSessionTimelineEntry } = await import('./session-timeline-log');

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
});
