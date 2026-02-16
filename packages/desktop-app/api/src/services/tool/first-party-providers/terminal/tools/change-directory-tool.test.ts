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

const { ChangeDirectoryTool } = require('./change-directory-tool');

describe('ChangeDirectoryTool', () => {
  const makeTypeResult = () => ({
    content: [{ type: 'text', text: 'ok' }],
    isError: false,
    _meta: {},
  });

  it('uses cmd-compatible quoting on Windows cmd shells', async () => {
    const tool = new ChangeDirectoryTool();
    const executeMock = jest
      .spyOn((tool as any).typeTool, 'execute')
      .mockResolvedValue(makeTypeResult());

    const terminalService = {
      getLatestTerminalId: jest.fn().mockReturnValue(undefined),
      getSession: jest.fn().mockReturnValue({
        shell: 'C:\\Windows\\System32\\cmd.exe',
        workingDirectory: 'C:\\Users\\Allen',
      }),
    } as any;

    await tool.execute(
      terminalService,
      { path: 'C:\\Program Files\\Aglit AI', windowId: 'terminal-1' },
      { sessionId: 'session-1' }
    );

    expect(executeMock).toHaveBeenCalledWith(
      terminalService,
      expect.objectContaining({
        text: 'cd /d "C:\\Program Files\\Aglit AI"',
        submit_command: true,
        interpret_escape_sequences: false,
        windowId: 'terminal-1',
      }),
      { sessionId: 'session-1' }
    );
  });

  it('uses Set-Location -LiteralPath on PowerShell shells', async () => {
    const tool = new ChangeDirectoryTool();
    const executeMock = jest
      .spyOn((tool as any).typeTool, 'execute')
      .mockResolvedValue(makeTypeResult());

    const terminalService = {
      getLatestTerminalId: jest.fn().mockReturnValue(undefined),
      getSession: jest.fn().mockReturnValue({
        shell: 'powershell.exe',
        workingDirectory: 'C:\\Users\\Allen',
      }),
    } as any;

    await tool.execute(
      terminalService,
      { path: "C:\\Users\\Allen\\O'Hara", windowId: 'terminal-2' },
      { sessionId: 'session-2' }
    );

    expect(executeMock).toHaveBeenCalledWith(
      terminalService,
      expect.objectContaining({
        text: "Set-Location -LiteralPath 'C:\\Users\\Allen\\O''Hara'",
        windowId: 'terminal-2',
      }),
      { sessionId: 'session-2' }
    );
  });

  it('uses POSIX-safe quoting on sh-like shells', async () => {
    const tool = new ChangeDirectoryTool();
    const executeMock = jest
      .spyOn((tool as any).typeTool, 'execute')
      .mockResolvedValue(makeTypeResult());

    const terminalService = {
      getLatestTerminalId: jest.fn().mockReturnValue(undefined),
      getSession: jest.fn().mockReturnValue({
        shell: '/bin/bash',
        workingDirectory: '/tmp',
      }),
    } as any;

    await tool.execute(
      terminalService,
      { path: "/tmp/agent's-dir", windowId: 'terminal-3' },
      { sessionId: 'session-3' }
    );

    expect(executeMock).toHaveBeenCalledWith(
      terminalService,
      expect.objectContaining({
        text: "cd -- '/tmp/agent'\\''s-dir'",
        windowId: 'terminal-3',
      }),
      { sessionId: 'session-3' }
    );
  });
});
