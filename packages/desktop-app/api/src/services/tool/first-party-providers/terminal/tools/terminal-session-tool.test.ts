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
import { validateGeneratedToolInput } from '../../../tool-input-schema-validation';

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

  it('rejects the unsupported submitCommand alias', () => {
    expect(
      validateGeneratedToolInput('p1_terminal', {
        action: 'type',
        text: 'echo "alias"',
        submitCommand: false,
        windowId: 'terminal-2',
      })
    ).toMatchObject({ ok: false, unknownFields: ['submitCommand'] });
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
          name: 'Web development server',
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
        name: 'Web development server',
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
          name: 'Approval verification',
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

  it('rejects unknown compatibility fields at the generated boundary', () => {
    expect(
      validateGeneratedToolInput('p1_terminal', {
        action: 'type',
        text: 'echo test',
        submit_command: true,
        submitCommand: false,
      })
    ).toMatchObject({ ok: false, unknownFields: ['submitCommand'] });
  });

  it('requires a non-empty terminal name at both generated and runtime boundaries', () => {
    expect(validateGeneratedToolInput('p1_terminal', { action: 'open' })).toMatchObject({
      ok: false,
    });
    expect(() => new TerminalSessionTool().validateArgs({ action: 'open', name: '  ' })).toThrow(
      'name is required and must be a non-empty string for open action.'
    );
    expect(
      validateGeneratedToolInput('p1_terminal', {
        action: 'open',
        name: 'Release monitor',
      })
    ).toMatchObject({ ok: true });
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
