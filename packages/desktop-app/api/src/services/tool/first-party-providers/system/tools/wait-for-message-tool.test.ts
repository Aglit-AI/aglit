/// <reference types="jest" />
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ReadableStream, TransformStream, WritableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';

import { container } from 'tsyringe';

import { PendingUserMessageService } from '../../../../chat/pending-user-message-service';

(globalThis as any).ReadableStream ??= ReadableStream;
(globalThis as any).WritableStream ??= WritableStream;
(globalThis as any).TransformStream ??= TransformStream;
(globalThis as any).MessageChannel ??= MessageChannel;
(globalThis as any).MessagePort ??= MessagePort;

const { WaitForMessageTool } =
  require('./wait-for-message-tool') as typeof import('./wait-for-message-tool');

describe('WaitForMessageTool', () => {
  const originalResolve = container.resolve.bind(container);

  beforeEach(() => {
    jest.clearAllMocks();
    container.resolve(PendingUserMessageService).clearAll();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('allows wait_for_message while recording-related todos remain unresolved', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wait-for-message-tool-'));
    const sessionDir = path.join(tmp, 'agents', 'agent-1', 'sessions', 'session-1');
    fs.mkdirSync(sessionDir, { recursive: true });

    jest.spyOn(container, 'resolve').mockImplementation((token: any) => {
      if (token === 'FileStorageManager') {
        return {
          getFullFilePath: () => sessionDir,
        } as any;
      }
      return originalResolve(token);
    });

    const pending = container.resolve(PendingUserMessageService);
    pending.queue('session-1', 'stop recording');

    const todoService = {
      getSummary: jest.fn().mockResolvedValue({
        allResolved: false,
        unresolvedItems: [
          { content: 'Record user singing via microphone' },
          { content: 'End recording and retrieve audio clip' },
          { content: 'Send clip to Suno as a smoky late-night jazz track' },
        ],
      }),
    };

    const tool = new WaitForMessageTool({} as any, todoService as any, {} as any);
    const result = await tool.execute({ greetingText: 'Recording is live.' }, {
      sessionId: 'session-1',
      agentId: 'agent-1',
    } as any);

    expect(result.isError).toBe(false);
    expect((result as any)._meta?.x_aglit_user_msg).toBe('stop recording');
    expect(todoService.getSummary).toHaveBeenCalledWith('agent-1', 'session-1');
  });

  it('rejects wait_for_message while unresolved todos do not depend on user input', async () => {
    const todoService = {
      getSummary: jest.fn().mockResolvedValue({
        allResolved: false,
        unresolvedItems: [
          { content: 'Generate the final song' },
          { content: 'Save the final file to home music' },
        ],
      }),
    };

    const tool = new WaitForMessageTool({} as any, todoService as any, {} as any);
    const result = await tool.execute({}, { sessionId: 'session-2', agentId: 'agent-1' } as any);

    expect(result.isError).toBe(true);
    expect((result as any).content?.[0]?.text).toContain(
      'Cannot use wait_for_message while todos are pending unless a remaining todo explicitly depends on user input.'
    );
  });

  it('rejects action choices that are only autonomous polling or deployment waits', async () => {
    const todoService = {
      getSummary: jest.fn().mockResolvedValue({
        allResolved: true,
        unresolvedItems: [],
      }),
    };

    const tool = new WaitForMessageTool({} as any, todoService as any, {} as any);
    const result = await tool.execute(
      {
        summary: 'Waiting for Vercel public URL verification to complete',
        actions: [
          { id: 'verify', label: 'Verify Deployment' },
          { id: 'wait-60', label: 'Wait 60 secs' },
        ],
      },
      { sessionId: 'session-autonomous-wait', agentId: 'agent-1' } as any
    );

    expect(result.isError).toBe(true);
    expect((result as any).content?.[0]?.text).toContain(
      'wait_for_message action choices are for real user decisions'
    );
  });

  it('allows wait_for_message when unresolved todos explicitly ask for location input', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wait-for-message-tool-'));
    const sessionDir = path.join(tmp, 'agents', 'agent-1', 'sessions', 'session-4');
    fs.mkdirSync(sessionDir, { recursive: true });

    jest.spyOn(container, 'resolve').mockImplementation((token: any) => {
      if (token === 'FileStorageManager') {
        return {
          getFullFilePath: () => sessionDir,
        } as any;
      }
      return originalResolve(token);
    });

    const pending = container.resolve(PendingUserMessageService);
    pending.queue('session-4', '94107');

    const todoService = {
      getSummary: jest.fn().mockResolvedValue({
        allResolved: false,
        unresolvedItems: [
          { content: "Get user's city or ZIP for Yelp coffee ranking" },
          { content: 'Rank strongest nearby coffee spots on Yelp with dish evidence' },
        ],
      }),
    };

    const tool = new WaitForMessageTool({} as any, todoService as any, {} as any);
    const result = await tool.execute({ summary: 'Waiting for location.' }, {
      sessionId: 'session-4',
      agentId: 'agent-1',
    } as any);

    expect(result.isError).toBe(false);
    expect((result as any)._meta?.x_aglit_user_msg).toBe('94107');
  });

  it('does not replay the current summon as a follow-up before the session is actually awaiting input', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wait-for-message-tool-'));
    const sessionDir = path.join(tmp, 'agents', 'agent-1', 'sessions', 'session-3');
    fs.mkdirSync(sessionDir, { recursive: true });
    fs.writeFileSync(
      path.join(sessionDir, 'session-config.json'),
      JSON.stringify(
        {
          createdAt: new Date().toISOString(),
          awaitingUserMessage: false,
          hiddenUntilUserMessage: false,
        },
        null,
        2
      ),
      'utf-8'
    );

    jest.spyOn(container, 'resolve').mockImplementation((token: any) => {
      if (token === 'FileStorageManager') {
        return {
          getFullFilePath: () => sessionDir,
        } as any;
      }
      return originalResolve(token);
    });

    const pending = container.resolve(PendingUserMessageService);
    setTimeout(() => {
      pending.queue('session-3', 'You can stop');
    }, 25);

    const chatHistoryService = {
      getConversationById: jest.fn().mockResolvedValue({
        messages: [
          {
            role: 'user',
            content: 'Use Myra for this. Start recording, then wait for me to say stop recording.',
            timestamp: '2026-03-10T03:58:17.841Z',
          },
          {
            role: 'assistant',
            content: 'Recording is live.',
            timestamp: '2026-03-10T03:58:35.586Z',
            metadata: { messageType: 'thought' },
          },
        ],
        toolExecutions: [],
      }),
    };

    const tool = new WaitForMessageTool({} as any, {} as any, chatHistoryService as any);
    const result = await tool.execute({ greetingText: 'Recording is live.' }, {
      sessionId: 'session-3',
      agentId: 'agent-1',
    } as any);

    expect(result.isError).toBe(false);
    expect((result as any)._meta?.x_aglit_user_msg).toBe('You can stop');
    expect(chatHistoryService.getConversationById).not.toHaveBeenCalled();
  });
});
