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

import { TerminalSessionTool } from './terminal-session-tool';
import { container } from 'tsyringe';
import { OpenTerminalTool } from './open-terminal';

describe('TerminalSessionTool type argument normalization', () => {
  const makeResult = () => ({
    content: [{ type: 'text', text: 'ok' }],
    isError: false,
    _meta: {},
  });

  it('defaults submit_command to true when omitted', async () => {
    const tool = new TerminalSessionTool();
    const executeMock = jest
      .spyOn((tool as any).typeTool, 'execute')
      .mockResolvedValue(makeResult());

    await tool.execute(
      {} as any,
      {
        action: 'type',
        text: 'echo "hello"',
        windowId: 'terminal-1',
      },
      { sessionId: 'session-1' } as any
    );

    expect(executeMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        text: 'echo "hello"',
        submit_command: true,
        windowId: 'terminal-1',
      }),
      { sessionId: 'session-1' }
    );
  });

  it('maps submitCommand alias to submit_command', async () => {
    const tool = new TerminalSessionTool();
    const executeMock = jest
      .spyOn((tool as any).typeTool, 'execute')
      .mockResolvedValue(makeResult());

    await tool.execute(
      {} as any,
      {
        action: 'type',
        text: 'echo "alias"',
        submitCommand: false,
        windowId: 'terminal-2',
      },
      { sessionId: 'session-2' } as any
    );

    expect(executeMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        text: 'echo "alias"',
        submit_command: false,
        windowId: 'terminal-2',
      }),
      { sessionId: 'session-2' }
    );
  });

  it('passes explicit windowId through open so configured PTYs can be reused', async () => {
    const tool = new TerminalSessionTool();
    const executeMock = jest.fn().mockResolvedValue(makeResult());
    const resolveMock = jest.spyOn(container, 'resolve').mockImplementation(token => {
      if (token === OpenTerminalTool) {
        return { execute: executeMock } as unknown as OpenTerminalTool;
      }
      return jest.requireActual('tsyringe').container.resolve(token as any);
    });

    try {
      await tool.execute(
        {} as any,
        {
          action: 'open',
          windowId: 'aglit-web-dev',
        },
        { sessionId: 'session-open' } as any
      );
    } finally {
      resolveMock.mockRestore();
    }

    expect(executeMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        windowId: 'aglit-web-dev',
      }),
      { sessionId: 'session-open' }
    );
  });

  it('submits an open command exactly once after the terminal is created', async () => {
    const tool = new TerminalSessionTool();
    const openExecuteMock = jest.fn().mockResolvedValue({
      content: [{ type: 'text', text: 'opened' }],
      isError: false,
      _meta: {
        windowId: 'terminal-approved',
        result: { windowId: 'terminal-approved', sessionId: 'session-open-command' },
      },
    });
    const typeExecuteMock = jest.spyOn((tool as any).typeTool, 'execute').mockResolvedValue({
      content: [{ type: 'text', text: 'submitted' }],
      isError: false,
      _meta: { result: { submitCommand: true } },
    });
    const resolveMock = jest.spyOn(container, 'resolve').mockImplementation(token => {
      if (token === OpenTerminalTool) {
        return { execute: openExecuteMock } as unknown as OpenTerminalTool;
      }
      return jest.requireActual('tsyringe').container.resolve(token as any);
    });

    let result;
    try {
      result = await tool.execute(
        {} as any,
        {
          action: 'open',
          command: "printf 'approved-once'",
        },
        { sessionId: 'session-open-command' } as any
      );
    } finally {
      resolveMock.mockRestore();
    }

    expect(openExecuteMock).toHaveBeenCalledTimes(1);
    expect(openExecuteMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.not.objectContaining({ command: expect.anything() }),
      { sessionId: 'session-open-command' }
    );
    expect(typeExecuteMock).toHaveBeenCalledTimes(1);
    expect(typeExecuteMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        windowId: 'terminal-approved',
        text: "printf 'approved-once'",
        submit_command: true,
      }),
      { sessionId: 'session-open-command' }
    );
    expect(result?._meta).toEqual(
      expect.objectContaining({ action: 'open', commandSubmitted: true })
    );
  });

  it('rejects conflicting submit flags', async () => {
    const tool = new TerminalSessionTool();
    expect(() =>
      tool.validateArgs({
        action: 'type',
        text: 'echo test',
        submit_command: true,
        submitCommand: false,
      } as any)
    ).toThrow('conflict');
  });

  it('maps run_command compatibility calls to query', async () => {
    const tool = new TerminalSessionTool();
    const executeMock = jest
      .spyOn((tool as any).queryTool, 'execute')
      .mockResolvedValue(makeResult());

    await tool.execute(
      {
        getSession: jest.fn().mockReturnValue({ shell: '/bin/zsh' }),
      } as any,
      {
        action: 'run_command',
        command: 'rg -n "linkedin" packages',
        path: '/Users/allen/Projects/aglit-ai',
        windowId: 'terminal-3',
      },
      { sessionId: 'session-3' } as any
    );

    expect(executeMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        command: 'cd "/Users/allen/Projects/aglit-ai" && rg -n "linkedin" packages',
        windowId: 'terminal-3',
      }),
      { sessionId: 'session-3' }
    );
  });

  it('lists terminal IDs scoped to the current session', async () => {
    const tool = new TerminalSessionTool();

    const result = await tool.execute(
      {
        getTerminalIds: jest.fn().mockReturnValue(['terminal-1', 'terminal-2']),
      } as any,
      { action: 'list' },
      { sessionId: 'session-list' } as any
    );

    expect(result.isError).toBe(false);
    expect(result._meta).toEqual(
      expect.objectContaining({
        action: 'list',
        sessionId: 'session-list',
        terminalIds: ['terminal-1', 'terminal-2'],
        terminalCount: 2,
      })
    );
  });

  it('routes view action to ViewTerminalTool', async () => {
    const tool = new TerminalSessionTool();
    const executeMock = jest
      .spyOn((tool as any).viewTool, 'execute')
      .mockResolvedValue(makeResult());

    await tool.execute(
      {} as any,
      {
        action: 'view',
        windowId: 'terminal-4',
      },
      { sessionId: 'session-4' } as any
    );

    expect(executeMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        windowId: 'terminal-4',
      }),
      { sessionId: 'session-4' }
    );
  });
});
