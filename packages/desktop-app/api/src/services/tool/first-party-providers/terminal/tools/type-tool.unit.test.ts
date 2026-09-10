/// <reference types="jest" />
/** @jest-environment node */

import 'reflect-metadata';

import { ReadableStream, TransformStream, WritableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';

(globalThis as any).ReadableStream ??= ReadableStream;
(globalThis as any).WritableStream ??= WritableStream;
(globalThis as any).TransformStream ??= TransformStream;
(globalThis as any).MessagePort ??= MessagePort;
(globalThis as any).MessageChannel ??= MessageChannel;

const { TypeTool } = require('./type-tool') as typeof import('./type-tool');
const { TerminalService } =
  require('../../../../core/terminal/terminal-automation-service') as typeof import('../../../../core/terminal/terminal-automation-service');
const { TerminalStreamParser } =
  require('../terminal-events') as typeof import('../terminal-events');

describe('TypeTool atomic command input', () => {
  it('does not report completion or reuse old output before shell hooks arrive', async () => {
    const session = { isActive: true, agentId: 'root-agent', commandHistory: [
      { id: 'old-command', command: 'old command', exitCode: 0, output: 'OLD_RESULT' },
    ], ptyBacklog: 'OLD_RESULT\n' };
    const service = {
      getSession: jest.fn().mockReturnValue(session),
      getTerminalBacklog: jest.fn().mockReturnValue('OLD_RESULT\n'),
      sendInput: jest.fn().mockResolvedValue({ output: 'OLD_RESULT', duration: 1 }),
    };
    const result = await new TypeTool().execute(service as any, {
      text: 'new command', windowId: 'terminal-1', submit_command: true,
      x_aglit_ai_tool_reason: 'Check fresh command output',
    }, { sessionId: 'session-1' } as any);
    const text = JSON.stringify(result.content);
    expect(text).not.toContain('OLD_RESULT');
    expect(text).not.toContain('Command Status: completed');
    expect(result._meta?.isProcessRunning).toBe(true);
    expect(result._meta?.commandExitCode).toBeNull();
  });


  it('clears pending input and submits the command in one terminal dispatch', async () => {
    const session = {
      isActive: true,
      activeCommandEntryId: undefined,
      agentId: 'root-agent',
    };
    const terminalService = {
      getSession: jest.fn().mockReturnValue(session),
      sendInput: jest.fn().mockResolvedValue({
        output: 'AGLE_1817_ATOMIC_MARKER_CLEAN',
        duration: 1,
      }),
    };

    const result = await new TypeTool().execute(
      terminalService as any,
      {
        text: 'echo AGLE_1817_ATOMIC_MARKER_CLEAN',
        windowId: 'terminal-1',
        submit_command: true,
        x_aglit_ai_tool_reason: 'Verify atomic input',
      },
      { sessionId: 'session-1' } as any
    );

    expect(result.isError).toBe(false);
    expect(terminalService.sendInput).toHaveBeenCalledTimes(1);
    expect(terminalService.sendInput).toHaveBeenCalledWith(
      'terminal-1',
      'echo AGLE_1817_ATOMIC_MARKER_CLEAN\r',
      true,
      'session-1',
      { clearPendingLine: true }
    );
  });

  it('writes the clear-line prelude and command synchronously in separate PTY writes', async () => {
    const pty = { write: jest.fn() };
    const session = {
      isActive: true,
      pty,
      ptyBacklog: '',
      privacyMode: 'private',
      commandHistory: [],
      agentId: 'root-agent',
      sessionId: 'session-1',
      windowId: 'terminal-1',
    };
    const service = Object.create(TerminalService.prototype) as any;
    service.getSession = jest.fn().mockReturnValue(session);
    service.ensurePty = jest.fn().mockReturnValue(pty);
    service.assertCommandResourceSafe = jest.fn();
    service.addToTerminalBuffer = jest.fn().mockResolvedValue(undefined);
    service.flushSessionBacklog = jest.fn().mockResolvedValue(undefined);

    await TerminalService.prototype.sendInput.call(
      service,
      'terminal-1',
      'echo AGLE_1817_ATOMIC_MARKER_CLEAN\r',
      false,
      'session-1',
      { clearPendingLine: true }
    );

    expect(pty.write).toHaveBeenCalledTimes(2);
    expect(pty.write).toHaveBeenNthCalledWith(1, '\u0015');
    expect(pty.write).toHaveBeenNthCalledWith(2, 'echo AGLE_1817_ATOMIC_MARKER_CLEAN\r');
    expect(service.addToTerminalBuffer).toHaveBeenCalledWith(
      'terminal-1',
      'echo AGLE_1817_ATOMIC_MARKER_CLEAN\r',
      ''
    );
  });

  it('returns after dispatch without owning the submitted command lifetime', async () => {
    const idleSession = {
      isActive: true,
      activeCommandEntryId: undefined,
      agentId: 'root-agent',
    };
    const runningSession = {
      ...idleSession,
      activeCommandEntryId: 'command-1',
    };
    const terminalService = {
      getSession: jest
        .fn()
        .mockReturnValueOnce(idleSession)
        .mockReturnValueOnce(runningSession),
      sendInput: jest.fn().mockResolvedValue({ output: 'starting', duration: 1 }),
      waitForCommandCompletion: jest.fn().mockResolvedValue({
        id: 'command-1',
        command: 'run failing command',
        output: 'finished with failure',
        exitCode: 7,
      }),
    };

    const result = await new TypeTool().execute(
      terminalService as any,
      {
        text: 'run failing command',
        windowId: 'terminal-1',
        submit_command: true,
        x_aglit_ai_tool_reason: 'Verify command completion',
      },
      { sessionId: 'session-1' } as any
    );

    expect(terminalService.waitForCommandCompletion).not.toHaveBeenCalled();
    expect(result.isError).toBe(false);
    expect(result._meta?.commandExitCode).toBeNull();
    expect(result._meta?.isProcessRunning).toBe(true);
    expect((result.content as Array<{ type: string; text: string }>)[0]).toMatchObject({
      type: 'text',
      text: expect.stringContaining('Process Status: RUNNING'),
    });
  });

  it('uses the completed command entry when the prompt returns before the first status check', async () => {
    const idleSessionBefore = {
      isActive: true,
      activeCommandEntryId: undefined,
      commandHistory: [],
      agentId: 'root-agent',
    };
    const completedEntry = {
      id: 'command-fast',
      command: 'printf FAST_APPROVAL_RESULT\r',
      output: 'FAST_APPROVAL_RESULT',
      rawOutput: 'FAST_APPROVAL_RESULT',
      exitCode: 0,
    };
    const idleSessionAfter = {
      ...idleSessionBefore,
      commandHistory: [completedEntry],
    };
    const terminalService = {
      getSession: jest
        .fn()
        .mockReturnValueOnce(idleSessionBefore)
        .mockReturnValue(idleSessionAfter),
      sendInput: jest.fn().mockResolvedValue({ output: 'printf', duration: 1 }),
      waitForCommandCompletion: jest.fn(),
    };

    const result = await new TypeTool().execute(
      terminalService as any,
      {
        text: 'printf FAST_APPROVAL_RESULT',
        windowId: 'terminal-fast',
        submit_command: true,
        x_aglit_ai_tool_reason: 'Verify fast completion',
      },
      { sessionId: 'session-fast' } as any
    );

    expect(terminalService.waitForCommandCompletion).not.toHaveBeenCalled();
    expect(result._meta?.result).toMatchObject({
      output: 'FAST_APPROVAL_RESULT',
      commandExitCode: 0,
    });
    expect((result.content as Array<{ type: string; text: string }>)[0]).toMatchObject({
      type: 'text',
      text: expect.stringContaining('FAST_APPROVAL_RESULT'),
    });
  });

  it('fills lastOutputPreview from the current command instead of the terminal backlog', async () => {
    const idleSession = {
      isActive: true,
      activeCommandEntryId: undefined,
      commandHistory: [],
      agentId: 'root-agent',
    };
    const terminalService = {
      getSession: jest.fn().mockReturnValueOnce(idleSession).mockReturnValue({
        ...idleSession, activeCommandEntryId: 'new-preview-command',
        commandHistory: [{ id: 'new-preview-command', output: 'TYPE_PREVIEW_OK' }],
      }),
      sendInput: jest.fn().mockResolvedValue({ output: '', duration: 1 }),
      getTerminalBacklog: jest
        .fn()
        .mockReturnValueOnce('admin@host % ')
        .mockReturnValue('admin@host % echo TYPE_PREVIEW_OK\nTYPE_PREVIEW_OK\nadmin@host %'),
    };

    const result = await new TypeTool().execute(
      terminalService as any,
      {
        text: 'echo TYPE_PREVIEW_OK',
        windowId: 'terminal-preview',
        submit_command: true,
        x_aglit_ai_tool_reason: 'Verify type preview',
      },
      { sessionId: 'session-preview' } as any
    );

    expect(terminalService.getTerminalBacklog).toHaveBeenCalledWith('terminal-preview');
    expect(result._meta?.result).toMatchObject({
      output: expect.stringContaining('TYPE_PREVIEW_OK'),
    });
    expect((result._meta as { terminal?: { lastOutputPreview?: string } } | undefined)?.terminal)
      .toMatchObject({
        lastOutputPreview: expect.stringContaining('TYPE_PREVIEW_OK'),
      });
    expect((result.content as Array<{ type: string; text: string }>)[0]).toMatchObject({
      type: 'text',
      text: expect.stringContaining('TYPE_PREVIEW_OK'),
    });
  });

  it('suppresses a PTY command echo with only its first byte duplicated', () => {
    const parser = new TerminalStreamParser();
    parser.setLastCommand('echo AGLE_1817_ATOMIC_MARKER_CLEAN');

    expect(parser.processChunk('eecho AGLE_1817_ATOMIC_MARKER_CLEAN\r\n', 'command-1')).toEqual([]);
  });
});
