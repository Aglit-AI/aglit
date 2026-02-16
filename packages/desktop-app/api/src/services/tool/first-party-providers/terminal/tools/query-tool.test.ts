const { ReadableStream } = require('node:stream/web');
const { MessageChannel, MessagePort } = require('node:worker_threads');

if (!(global as any).ReadableStream) {
  (global as any).ReadableStream = ReadableStream;
}
if (!(global as any).MessagePort) {
  (global as any).MessagePort = MessagePort;
}
if (!(global as any).MessageChannel) {
  (global as any).MessageChannel = MessageChannel;
}

import { QueryTool, validateReadOnlyCommand } from './query-tool';

describe('validateReadOnlyCommand', () => {
  it('allows Windows dir listing commands', () => {
    const result = validateReadOnlyCommand('dir /s /b *deploy*');
    expect(result.valid).toBe(true);
  });

  it('allows Windows findstr search commands', () => {
    const result = validateReadOnlyCommand('findstr /i deploy *.log');
    expect(result.valid).toBe(true);
  });

  it('allows where as read-only file info command', () => {
    const result = validateReadOnlyCommand('where git');
    expect(result.valid).toBe(true);
  });

  it('rejects dangerous command chaining', () => {
    const result = validateReadOnlyCommand('dir && del /q deploy.log');
    expect(result.valid).toBe(false);
  });
});

describe('QueryTool backlog fallback', () => {
  const makeTerminalService = (options?: { output?: string; backlog?: string }) =>
    ({
      getLatestTerminalId: jest.fn().mockReturnValue(undefined),
      getSession: jest.fn().mockImplementation(() => ({
        isActive: true,
        agentId: 'agent-1',
        activeCommandEntryId: null,
      })),
      sendInput: jest.fn().mockResolvedValue({
        output: options?.output ?? '',
        duration: 12,
      }),
      getTerminalBacklogSnapshot: jest
        .fn()
        .mockResolvedValue(options?.backlog ?? 'prompt> echo "fallback"\nfallback\nprompt>'),
    }) as any;

  it('uses terminal backlog when query output is empty', async () => {
    const tool = new QueryTool();
    const terminalService = makeTerminalService({ output: '' });

    const result = await tool.execute(
      terminalService,
      {
        command: 'echo "fallback"',
        windowId: 'terminal-1',
      },
      {
        sessionId: 'session-1',
        agentId: 'agent-1',
      } as any
    );

    const text = (result.content?.[0] as { type: 'text'; text: string } | undefined)?.text ?? '';
    expect(text).toContain('Output (from terminal backlog)');
    expect(text).toContain('fallback');
    expect(result._meta?.outputFromBacklogFallback).toBe(true);
    expect(result._meta?.result?.output).toContain('fallback');
  });

  it('trims oversized backlog fallback output', async () => {
    const tool = new QueryTool();
    const oversizedBacklog = Array.from({ length: 400 }, (_, idx) => `line-${idx}`).join('\n');
    const terminalService = makeTerminalService({ output: '', backlog: oversizedBacklog });

    const result = await tool.execute(
      terminalService,
      {
        command: 'echo "trim"',
        windowId: 'terminal-2',
      },
      {
        sessionId: 'session-2',
        agentId: 'agent-1',
      } as any
    );

    const text = (result.content?.[0] as { type: 'text'; text: string } | undefined)?.text ?? '';
    expect(result._meta?.outputFromBacklogFallback).toBe(true);
    expect(result._meta?.backlogFallbackTrimmed).toBe(true);
    expect(text).toContain('Backlog output trimmed');
    expect(text).toContain('line-399');
  });
});
