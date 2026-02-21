const { ReadableStream } = require('node:stream/web');
const { MessageChannel, MessagePort } = require('node:worker_threads');
const fs = require('fs');
const os = require('os');
const path = require('path');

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
  let tempRoot: string;

  beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-cd-tool-'));
  });

  afterEach(() => {
    if (tempRoot && fs.existsSync(tempRoot)) {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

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

  it('expands tilde paths before issuing POSIX cd commands', async () => {
    const tool = new ChangeDirectoryTool();
    const executeMock = jest
      .spyOn((tool as any).typeTool, 'execute')
      .mockResolvedValue(makeTypeResult());

    const terminalService = {
      getLatestTerminalId: jest.fn().mockReturnValue(undefined),
      getSession: jest.fn().mockReturnValue({
        shell: '/bin/zsh',
        workingDirectory: '/tmp',
      }),
    } as any;

    await tool.execute(
      terminalService,
      { path: '~/Projects/aglit-ai', windowId: 'terminal-tilde' },
      { sessionId: 'session-tilde' }
    );

    expect(executeMock).toHaveBeenCalledWith(
      terminalService,
      expect.objectContaining({
        text: `cd -- '${path.join(os.homedir(), 'Projects', 'aglit-ai')}'`,
        windowId: 'terminal-tilde',
      }),
      { sessionId: 'session-tilde' }
    );
  });

  it('adds a concise p1_code hint when repo instructions are present', async () => {
    const tool = new ChangeDirectoryTool();
    jest.spyOn((tool as any).typeTool, 'execute').mockResolvedValue(makeTypeResult());

    const repoDir = path.join(tempRoot, 'repo-with-instructions');
    fs.mkdirSync(repoDir, { recursive: true });
    const instructionContent = '# AGENTS.md\n' + 'very long content\n'.repeat(500);
    fs.writeFileSync(path.join(repoDir, 'AGENTS.md'), instructionContent, 'utf8');

    const terminalService = {
      getLatestTerminalId: jest.fn().mockReturnValue(undefined),
      getSession: jest.fn().mockReturnValue({
        shell: '/bin/bash',
        workingDirectory: tempRoot,
      }),
    } as any;

    const result = await tool.execute(
      terminalService,
      { path: repoDir, windowId: 'terminal-4' },
      { sessionId: 'session-4' }
    );

    const text = (result.content?.[0] as { type: 'text'; text: string } | undefined)?.text ?? '';
    expect(text).toContain('Repo Instructions Detected');
    expect(text).toContain('AGENTS.md');
    expect(text).toContain('p1_code');
    expect(text).not.toContain(instructionContent);
    expect(result._meta?.contextFile).toContain('AGENTS.md');
    expect(result._meta?.contextFileName).toBe('AGENTS.md');
    expect(result._meta?.action).toBe('change_directory');
  });

  it('detects lowercase instruction files', async () => {
    const tool = new ChangeDirectoryTool();
    jest.spyOn((tool as any).typeTool, 'execute').mockResolvedValue(makeTypeResult());

    const repoDir = path.join(tempRoot, 'repo-lowercase');
    fs.mkdirSync(repoDir, { recursive: true });
    fs.writeFileSync(path.join(repoDir, 'agents.md'), '# lowercase file', 'utf8');

    const terminalService = {
      getLatestTerminalId: jest.fn().mockReturnValue(undefined),
      getSession: jest.fn().mockReturnValue({
        shell: '/bin/bash',
        workingDirectory: tempRoot,
      }),
    } as any;

    const result = await tool.execute(
      terminalService,
      { path: repoDir, windowId: 'terminal-5' },
      { sessionId: 'session-5' }
    );

    const text = (result.content?.[0] as { type: 'text'; text: string } | undefined)?.text ?? '';
    expect(text).toContain('agents.md');
    expect(result._meta?.contextFileName).toBe('agents.md');
  });
});
