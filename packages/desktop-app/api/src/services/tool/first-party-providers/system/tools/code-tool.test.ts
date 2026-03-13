/// <reference types="jest" />
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import type {
  CommandSpec,
  EnvironmentContext,
  HostConfigParams,
  ProviderAdapter,
  SanitizedArgs,
} from '../../../../provider/adapters/base-adapter';
import { PathManager } from '../../../../../utils/path-manager';

jest.mock('../../../../core/terminal/terminal-automation-service', () => ({
  TerminalService: class MockTerminalService {},
}));
jest.mock('../../../../provider/adapters/claude-adapter', () => ({
  ClaudeAdapter: class MockClaudeAdapter {},
}));
jest.mock('../../../../provider/adapters/codex-adapter', () => ({
  CodexAdapter: class MockCodexAdapter {},
}));
jest.mock('../../../../provider/adapters/gemini-adapter', () => ({
  GeminiAdapter: class MockGeminiAdapter {},
}));

import { CodeTool } from './code-tool';

const createMockAdapter = (
  capturePrompt: (prompt: string | undefined) => void
): jest.Mocked<ProviderAdapter> => {
  const sanitizeArgs = jest.fn((providerArgs: string[], prompt?: string): SanitizedArgs => {
    capturePrompt(prompt);
    return {
      cliArgs: providerArgs,
      isInteractive: prompt === undefined,
      interactivePreferred: true,
      promptText: prompt,
    };
  });

  const getCommandSpec = jest.fn(
    async (_nodeExecutable: string, sanitized: SanitizedArgs): Promise<CommandSpec> => ({
      commandExecutable: 'codex',
      commandArgs: sanitized.cliArgs,
    })
  );

  const buildEnvironment = jest.fn((_context: EnvironmentContext) => ({}));
  const prepareSession = jest.fn(
    (_agentId: string, _sessionId: string, _sessionPath: string, _workingDirectory: string) =>
      undefined
  );
  const writeConfigToHost = jest.fn((_params: HostConfigParams) => undefined);

  return {
    provider: 'codex',
    displayName: 'Codex',
    sanitizeArgs,
    getCommandSpec,
    buildConfig: jest.fn(() => ''),
    writeConfigToHost,
    buildEnvironment,
    prepareSession,
    generateServerName: jest.fn((_agentId: string) => 'aglit-test'),
    attachImage: jest.fn(
      (_imagePath: string, _mimeType: string, sanitizedArgs: SanitizedArgs): SanitizedArgs =>
        sanitizedArgs
    ),
    buildStdinContent: jest.fn(() => null),
  };
};

describe('CodeTool', () => {
  let projectPath: string;

  beforeEach(() => {
    projectPath = fs.mkdtempSync(path.join(os.tmpdir(), 'code-tool-test-'));
    jest
      .spyOn(PathManager, 'getMCPStandalonePath')
      .mockReturnValue(path.join(projectPath, 'mcp-stdio-server.js'));
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
    fs.rmSync(projectPath, { recursive: true, force: true });
  });

  it('launches with the provided project directory and embeds mandatory rules in oneshot prompt', async () => {
    const tool = new CodeTool();
    let capturedPrompt: string | undefined;
    const adapter = createMockAdapter(prompt => {
      capturedPrompt = prompt;
    });

    const createStandaloneTerminal = jest.fn(() => ({
      windowId: 'terminal-1',
      streamId: 'stream-1',
    }));
    const sendInput = jest.fn().mockResolvedValue(undefined);

    jest.spyOn(tool as any, 'getAdapter').mockReturnValue(adapter);
    jest.spyOn(tool as any, 'getTerminalService').mockReturnValue({
      createStandaloneTerminal,
      sendInput,
    });

    const result = await tool.execute(
      {
        action: 'launch',
        provider: 'codex',
        projectPath,
        oneshot: true,
        task: 'Create a marker file named launch-proof.txt with the text READY.',
      },
      { agentId: 'root-agent' } as any
    );

    expect(result.isError).toBe(false);
    expect(createStandaloneTerminal).toHaveBeenCalledWith(
      expect.objectContaining({
        workingDirectory: path.resolve(projectPath),
      })
    );
    expect(sendInput).not.toHaveBeenCalled();
    expect(capturedPrompt).toContain('[MANDATORY RULES]');
    expect(capturedPrompt).toContain(
      'NEVER EVER REVERT, DELETE, OR GIT RESET/CHECKOUT JUST BECAUSE YOU DETECTED ANOTHER AGENT MAKING CHANGES.'
    );
    expect(capturedPrompt).toContain(
      'YOU MUST START OR FIX LOCAL DEV INFRASTRUCTURE WHEN TESTS DEPEND ON IT. DO NOT CLAIM YOU COULD NOT TEST JUST BECAUSE THE LOCAL DEV SERVER WAS NOT RUNNING.'
    );
    expect(capturedPrompt).toContain('[TASK]');
    expect(capturedPrompt).toContain('Create a marker file named launch-proof.txt');

    const payload = (result as any)._meta?.result;
    expect(payload?.projectPath).toBe(path.resolve(projectPath));
    expect(payload?.mode).toBe('oneshot');
  });

  it('defaults to oneshot mode when the caller omits the oneshot flag', async () => {
    const tool = new CodeTool();
    let capturedPrompt: string | undefined;
    const adapter = createMockAdapter(prompt => {
      capturedPrompt = prompt;
    });

    const createStandaloneTerminal = jest.fn(() => ({
      windowId: 'terminal-default',
      streamId: 'stream-default',
    }));
    const sendInput = jest.fn().mockResolvedValue(undefined);

    jest.spyOn(tool as any, 'getAdapter').mockReturnValue(adapter);
    jest.spyOn(tool as any, 'getTerminalService').mockReturnValue({
      createStandaloneTerminal,
      sendInput,
    });

    const result = await tool.execute(
      {
        action: 'launch',
        provider: 'codex',
        projectPath,
        task: 'Implement the requested change and finish autonomously.',
      },
      { agentId: 'root-agent' } as any
    );

    expect(result.isError).toBe(false);
    expect(sendInput).not.toHaveBeenCalled();
    expect(capturedPrompt).toContain('Autonomous oneshot mode');
    expect((result as any)._meta?.result?.oneshot).toBe(true);
    expect((result as any)._meta?.result?.mode).toBe('oneshot');
  });

  it('rejects interactive launch when no task is provided', async () => {
    const tool = new CodeTool();
    const adapter = createMockAdapter(() => undefined);

    const createStandaloneTerminal = jest.fn(() => ({
      windowId: 'terminal-2',
      streamId: 'stream-2',
    }));
    const sendInput = jest.fn().mockResolvedValue(undefined);

    jest.spyOn(tool as any, 'getAdapter').mockReturnValue(adapter);
    jest.spyOn(tool as any, 'getTerminalService').mockReturnValue({
      createStandaloneTerminal,
      sendInput,
    });

    const result = await tool.execute(
      {
        action: 'launch',
        provider: 'codex',
        projectPath,
        oneshot: false,
      },
      { agentId: 'root-agent' } as any
    );

    expect(result.isError).toBe(true);
    const responseText = (result.content?.[0] as any)?.text || '';
    expect(responseText.toLowerCase()).toContain('task is required when oneshot=false');
    expect(createStandaloneTerminal).not.toHaveBeenCalled();
    expect(sendInput).not.toHaveBeenCalled();
  });

  it('submits the interactive bootstrap prompt when task is provided', async () => {
    jest.useFakeTimers();
    const tool = new CodeTool();
    const adapter = createMockAdapter(() => undefined);

    const createStandaloneTerminal = jest.fn(() => ({
      windowId: 'terminal-2',
      streamId: 'stream-2',
    }));
    const sendInput = jest.fn().mockResolvedValue(undefined);

    jest.spyOn(tool as any, 'getAdapter').mockReturnValue(adapter);
    jest.spyOn(tool as any, 'getTerminalService').mockReturnValue({
      createStandaloneTerminal,
      sendInput,
    });

    const result = await tool.execute(
      {
        action: 'launch',
        provider: 'codex',
        projectPath,
        oneshot: false,
        task: 'Inspect the repo and wait for confirmation before edits.',
      },
      { agentId: 'root-agent' } as any
    );

    expect(result.isError).toBe(false);
    expect((result as any)._meta?.result?.taskSubmitted).toBe(true);
    expect(sendInput).not.toHaveBeenCalled();

    jest.advanceTimersByTime(1500);
    await Promise.resolve();

    expect(sendInput).toHaveBeenCalledTimes(1);
    const prompt = sendInput.mock.calls[0]?.[1] as string;
    expect(prompt).toContain('[MANDATORY RULES]');
    expect(prompt).toContain('Inspect the repo and wait for confirmation before edits.');
  });

  it('reuses the top-level tool session ID for MCP session wiring when provided', async () => {
    const tool = new CodeTool();
    const adapter = createMockAdapter(() => undefined);

    const createStandaloneTerminal = jest.fn(() => ({
      windowId: 'terminal-3',
      streamId: 'stream-3',
    }));
    const sendInput = jest.fn().mockResolvedValue(undefined);

    jest.spyOn(tool as any, 'getAdapter').mockReturnValue(adapter);
    jest.spyOn(tool as any, 'getTerminalService').mockReturnValue({
      createStandaloneTerminal,
      sendInput,
    });

    const result = await tool.execute(
      {
        action: 'launch',
        provider: 'codex',
        projectPath,
        oneshot: true,
        task: 'Check session id passthrough.',
      },
      { agentId: 'root-agent', sessionId: 'session-root-123' } as any
    );

    expect(result.isError).toBe(false);
    expect(adapter.buildEnvironment).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'session-root-123',
      })
    );
    expect(adapter.prepareSession).toHaveBeenCalledWith(
      'root-agent',
      'session-root-123',
      path.resolve(projectPath),
      path.resolve(projectPath)
    );

    const payload = (result as any)._meta?.result;
    expect(payload?.codeSessionId).toBe('session-root-123');
  });

  it('formats Windows commands with a PowerShell-safe call operator', () => {
    const tool = new CodeTool();
    jest.spyOn(tool as any, 'getCommandShellFlavor').mockReturnValue('powershell');

    const command = (tool as any).buildCommandLine('C:\\Program Files\\nodejs\\node.exe', [
      'C:\\Users\\Allen\\Projects\\aglit-ai\\node_modules\\@google\\gemini-cli\\dist\\index.js',
      '--version',
    ]);

    expect(command).toBe(
      '& "C:\\Program Files\\nodejs\\node.exe" "C:\\Users\\Allen\\Projects\\aglit-ai\\node_modules\\@google\\gemini-cli\\dist\\index.js" "--version"'
    );
  });
});
