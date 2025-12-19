import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { ToolExecutionContext } from '../../../tool-provider-types';
import { PathManager } from '../../../../../utils/path-manager';
import { ViewChatTool } from './view-chat-tool';

describe('ViewChatTool', () => {
  let tool: ViewChatTool;
  let tempUserDataDir: string;
  let pathSpy: jest.SpiedFunction<typeof PathManager.getUserDataPath>;

  beforeEach(() => {
    tool = new ViewChatTool();
    tempUserDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'view-chat-tool-test-'));
    pathSpy = jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tempUserDataDir);
  });

  afterEach(() => {
    pathSpy?.mockRestore();
    if (tempUserDataDir && fs.existsSync(tempUserDataDir)) {
      fs.rmSync(tempUserDataDir, { recursive: true, force: true });
    }
  });

  const writeConversationLog = (
    agentId: string,
    sessionId: string,
    entries: Record<string, unknown>[] | null
  ) => {
    const sessionDir = path.join(tempUserDataDir, 'agents', agentId, 'sessions', sessionId);
    fs.mkdirSync(sessionDir, { recursive: true });
    const logPath = path.join(sessionDir, 'conversation.jsonl');
    const serialized = entries?.length
      ? entries.map(entry => JSON.stringify(entry)).join('\n')
      : '';
    fs.writeFileSync(logPath, serialized, 'utf8');
  };

  describe('metadata', () => {
    it('exposes expected identifiers and descriptions', () => {
      expect(tool.id).toBe('p1_system_view_chat');
      expect(tool.description).toContain('Return the recent chat history');
      expect(tool.shortDescription).toBe('View chat history');
      expect(tool.categories).toEqual(expect.arrayContaining(['System', 'Chat']));
    });

    it('defines an input schema with optional filters', () => {
      const schema = tool.inputSchema;
      expect(schema.type).toBe('object');
      const properties = schema.properties ?? {};
      expect(typeof properties).toBe('object');
      if ('limit' in properties) {
        const limit = properties.limit as { minimum?: number; maximum?: number };
        expect(limit.minimum).toBe(1);
        expect(limit.maximum).toBe(200);
      }
      if (schema.required) {
        expect(schema.required).toEqual([]);
      }
    });
  });

  const getFirstText = (result: any): string => {
    const content = result.content as Array<{ text?: string }> | undefined;
    return content?.[0]?.text ?? '';
  };

  const getEntries = (result: any): any[] => {
    const entries = result._meta?.entries as any;
    return Array.isArray(entries) ? entries : [];
  };

  describe('execute', () => {
    it('returns an error when agent ID cannot be resolved', async () => {
      const result = await tool.execute({});
      expect(result.isError).toBe(true);
      expect(getFirstText(result)).toContain('Agent ID is required');
    });

    it('returns an error when session ID cannot be resolved', async () => {
      const result = await tool.execute({ agent_id: 'test-agent' });
      expect(result.isError).toBe(true);
      expect(getFirstText(result)).toContain('Session ID is required');
    });

    it('returns an error when the session directory is missing', async () => {
      const result = await tool.execute({ agent_id: 'ghost', session_id: 'missing' });
      expect(result.isError).toBe(true);
      expect(getFirstText(result)).toContain("does not exist for agent 'ghost'");
    });

    it('gracefully reports sessions that have no stored history yet', async () => {
      writeConversationLog('alpha', 'session-one', null);

      const result = await tool.execute({ agent_id: 'alpha', session_id: 'session-one' });
      expect(result.isError).toBe(false);
      expect(getFirstText(result)).toContain('No chat history recorded yet');
      expect(result._meta).toEqual(
        expect.objectContaining({
          agentId: 'alpha',
          sessionId: 'session-one',
          entries: [],
        })
      );
    });

    it('returns the most recent entries up to the requested limit', async () => {
      const entries = [
        { role: 'user', content: 'First question', timestamp: '2024-01-01T00:00:00.000Z' },
        { role: 'assistant', content: 'Initial answer', timestamp: '2024-01-01T00:01:00.000Z' },
        { role: 'user', content: 'Follow-up', timestamp: '2024-01-01T00:02:00.000Z' },
      ];
      writeConversationLog('beta', 'session-two', entries);

      const result = await tool.execute({
        agent_id: 'beta',
        session_id: 'session-two',
        limit: 2,
      });

      expect(result.isError).toBe(false);
      expect(getFirstText(result)).toContain('Assistant: Initial answer');
      expect(getFirstText(result)).toContain('User: Follow-up');
      expect(getEntries(result)).toHaveLength(2);
      expect(getEntries(result)[0]).toMatchObject({
        role: 'assistant',
        content: 'Initial answer',
      });
      expect(getEntries(result)[1]).toMatchObject({
        role: 'user',
        content: 'Follow-up',
      });
    });

    it('falls back to the context agent/session when args are omitted', async () => {
      const entries = [
        { role: 'user', content: 'Context-driven', timestamp: '2024-01-01T03:00:00.000Z' },
      ];
      writeConversationLog('ctx-agent', 'ctx-session', entries);

      const context: ToolExecutionContext = {
        id: 'context-exec',
        agentId: 'ctx-agent',
        sessionId: 'ctx-session',
      };

      const result = await tool.execute({ limit: -5 }, context);

      expect(result.isError).toBe(false);
      expect(getFirstText(result)).toContain('Context-driven');
      // limit: -5 should clamp to 1 entry
      expect(getEntries(result)).toHaveLength(1);
      expect(getEntries(result)[0]?.role).toBe('user');
    });
  });
});
