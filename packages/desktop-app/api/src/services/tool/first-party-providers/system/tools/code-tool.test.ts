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

    const generateTerminalId = jest.fn().mockReturnValue('terminal-1');
    const getOrCreateSession = jest.fn().mockResolvedValue({
      windowId: 'terminal-1',
      sessionId: 'code-session-1',
    });
    const sendInput = jest.fn().mockResolvedValue(undefined);
    const hasLiveSession = jest.fn().mockReturnValue(false);
    const getTerminalBacklog = jest.fn().mockReturnValue('Implemented change\nTests passed');
    const getSession = jest.fn().mockReturnValue({ lastExitCode: 0 });

    jest.spyOn(tool as any, 'getAdapter').mockReturnValue(adapter);
    jest.spyOn(tool as any, 'getTerminalService').mockReturnValue({
      generateTerminalId,
      getOrCreateSession,
      sendInput,
      hasLiveSession,
      getTerminalBacklog,
      getSession,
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
    expect(getOrCreateSession).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        windowId: 'terminal-1',
        workingDirectory: path.resolve(projectPath),
      }),
      'root-agent'
    );
    expect(sendInput).not.toHaveBeenCalled();
    expect(hasLiveSession).toHaveBeenCalledWith('terminal-1');
    expect(capturedPrompt).toContain('[MANDATORY RULES]');
    expect(capturedPrompt).toContain(
      'NEVER EVER REVERT, DELETE, OR GIT RESET/CHECKOUT JUST BECAUSE YOU DETECTED ANOTHER AGENT MAKING CHANGES.'
    );
    expect(capturedPrompt).toContain(
      'YOU MUST START OR FIX LOCAL DEV INFRASTRUCTURE WHEN TESTS DEPEND ON IT. DO NOT CLAIM YOU COULD NOT TEST JUST BECAUSE THE LOCAL DEV SERVER WAS NOT RUNNING.'
    );
    expect(capturedPrompt).toContain(
      'FOR IMPLEMENTATION OR PR TASKS, CREATE AND WORK FROM A DEDICATED GIT WORKTREE INSTEAD OF THE DEFAULT CHECKOUT.'
    );
    expect(capturedPrompt).toContain(
      'FOR IMPLEMENTATION TASKS THAT REQUIRE REVIEW, PUSH THE WORKTREE BRANCH AND OPEN A GITHUB PULL REQUEST, THEN RETURN THE PR URL.'
    );
    expect(capturedPrompt).toContain('[COMPLETION CONTRACT]');
    expect(capturedPrompt).toContain('AGLIT_WORKTREE_PATH=/absolute/path');
    expect(capturedPrompt).toContain(
      'AGLIT_PR_URL=https://github.com/owner/repo/pull/123 or N/A'
    );
    expect(capturedPrompt).toContain(
      'CAPTURE PROOF OF BEHAVIOR: UI EVIDENCE (SCREENSHOT/VIDEO) PLUS BACKEND REQUEST/RESPONSE EVIDENCE (LOGS, NETWORK, OR TEST OUTPUT).'
    );
    expect(capturedPrompt).toContain('[TASK]');
    expect(capturedPrompt).toContain('Create a marker file named launch-proof.txt');

    const payload = (result as any)._meta?.result;
    expect(payload?.projectPath).toBe(path.resolve(projectPath));
    expect(payload?.mode).toBe('oneshot');
    expect(payload?.completed).toBe(true);
    expect(payload?.exitCode).toBe(0);
    expect(payload?.outputPreview).toContain('Tests passed');
    expect(payload?.autoApproveToolsEnabled).toBe(false);
    expect((result as any)._meta?.actionLabel).toBe('Launch Codex CLI');
    expect((result as any)._meta?.appIcon).toBe('/openai-favicon.png');
    expect(tool.description).toContain('p1_system wait');
  });

  it('defaults to oneshot mode when the caller omits the oneshot flag', async () => {
    const tool = new CodeTool();
    let capturedPrompt: string | undefined;
    const adapter = createMockAdapter(prompt => {
      capturedPrompt = prompt;
    });

    const generateTerminalId = jest.fn().mockReturnValue('terminal-default');
    const getOrCreateSession = jest.fn().mockResolvedValue({
      windowId: 'terminal-default',
      sessionId: 'code-session-default',
    });
    const sendInput = jest.fn().mockResolvedValue(undefined);
    const hasLiveSession = jest.fn().mockReturnValue(false);
    const getTerminalBacklog = jest.fn().mockReturnValue('Autonomous run finished');
    const getSession = jest.fn().mockReturnValue({ lastExitCode: 0 });

    jest.spyOn(tool as any, 'getAdapter').mockReturnValue(adapter);
    jest.spyOn(tool as any, 'getTerminalService').mockReturnValue({
      generateTerminalId,
      getOrCreateSession,
      sendInput,
      hasLiveSession,
      getTerminalBacklog,
      getSession,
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

  it('captures explicit worktree, PR URL, and proof markers from oneshot output', async () => {
    const tool = new CodeTool();
    const adapter = createMockAdapter(() => undefined);

    const generateTerminalId = jest.fn().mockReturnValue('terminal-evidence');
    const getOrCreateSession = jest.fn().mockResolvedValue({
      windowId: 'terminal-evidence',
      sessionId: 'code-session-evidence',
    });
    const sendInput = jest.fn().mockResolvedValue(undefined);
    const hasLiveSession = jest.fn().mockReturnValue(false);
    const getTerminalBacklog = jest.fn().mockReturnValue(
      [
        'Done.',
        'AGLIT_WORKTREE_PATH=/tmp/aglit-worktrees/stock-feature',
        'AGLIT_PR_URL=https://github.com/Aglit-AI/aglit-ai/pull/1234',
        'AGLIT_PROOF_PATH=/tmp/aglit-worktrees/stock-feature/docs/proof.md',
      ].join('\n')
    );
    const getSession = jest.fn().mockReturnValue({ lastExitCode: 0 });

    jest.spyOn(tool as any, 'getAdapter').mockReturnValue(adapter);
    jest.spyOn(tool as any, 'ensureRootAgentAutoApprove').mockResolvedValue(true);
    jest.spyOn(tool as any, 'getTerminalService').mockReturnValue({
      generateTerminalId,
      getOrCreateSession,
      sendInput,
      hasLiveSession,
      getTerminalBacklog,
      getSession,
    });

    const result = await tool.execute(
      {
        action: 'launch',
        provider: 'codex',
        projectPath,
        oneshot: true,
        task: 'Implement feature and open PR.',
      },
      { agentId: 'root-agent', sessionId: 'session-pr-evidence' } as any
    );

    expect(result.isError).toBe(false);
    const payload = (result as any)._meta?.result;
    expect(payload?.worktreePath).toBe('/tmp/aglit-worktrees/stock-feature');
    expect(payload?.pullRequestUrl).toBe('https://github.com/Aglit-AI/aglit-ai/pull/1234');
    expect(payload?.proofPath).toBe('/tmp/aglit-worktrees/stock-feature/docs/proof.md');
    expect(payload?.autoApproveToolsEnabled).toBe(true);
  });

  it('enables auto-approve in session-config for root-agent sessions', async () => {
    const tool = new CodeTool();
    const adapter = createMockAdapter(() => undefined);
    const userDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'code-tool-userdata-'));

    const generateTerminalId = jest.fn().mockReturnValue('terminal-root-auto');
    const getOrCreateSession = jest.fn().mockResolvedValue({
      windowId: 'terminal-root-auto',
      sessionId: 'code-session-root-auto',
    });
    const sendInput = jest.fn().mockResolvedValue(undefined);
    const hasLiveSession = jest.fn().mockReturnValue(false);
    const getTerminalBacklog = jest.fn().mockReturnValue('Done');
    const getSession = jest.fn().mockReturnValue({ lastExitCode: 0 });

    jest.spyOn(tool as any, 'getAdapter').mockReturnValue(adapter);
    jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(userDataRoot);
    jest.spyOn(tool as any, 'getTerminalService').mockReturnValue({
      generateTerminalId,
      getOrCreateSession,
      sendInput,
      hasLiveSession,
      getTerminalBacklog,
      getSession,
    });

    const sessionId = 'root-auto-approve-session';
    const result = await tool.execute(
      {
        action: 'launch',
        provider: 'codex',
        projectPath,
        oneshot: true,
        task: 'Implement feature and exit.',
      },
      { agentId: 'root-agent', sessionId } as any
    );

    expect(result.isError).toBe(false);
    const payload = (result as any)._meta?.result;
    expect(payload?.autoApproveToolsEnabled).toBe(true);

    const configPath = path.join(
      userDataRoot,
      'agents',
      'root-agent',
      'sessions',
      sessionId,
      'session-config.json'
    );
    expect(fs.existsSync(configPath)).toBe(true);
    const sessionConfig = JSON.parse(fs.readFileSync(configPath, 'utf8')) as Record<string, unknown>;
    expect(sessionConfig.autoApproveTools).toBe(true);
  });

  it('rejects interactive launch when no task is provided', async () => {
    const tool = new CodeTool();
    const adapter = createMockAdapter(() => undefined);

    const generateTerminalId = jest.fn().mockReturnValue('terminal-2');
    const getOrCreateSession = jest.fn().mockResolvedValue({
      windowId: 'terminal-2',
      sessionId: 'code-session-2',
    });
    const sendInput = jest.fn().mockResolvedValue(undefined);

    jest.spyOn(tool as any, 'getAdapter').mockReturnValue(adapter);
    jest.spyOn(tool as any, 'getTerminalService').mockReturnValue({
      generateTerminalId,
      getOrCreateSession,
      sendInput,
      hasLiveSession: jest.fn(),
      getTerminalBacklog: jest.fn(),
      getSession: jest.fn(),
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
    expect(getOrCreateSession).not.toHaveBeenCalled();
    expect(sendInput).not.toHaveBeenCalled();
  });

  it('submits the interactive bootstrap prompt when task is provided', async () => {
    jest.useFakeTimers();
    const tool = new CodeTool();
    const adapter = createMockAdapter(() => undefined);

    const generateTerminalId = jest.fn().mockReturnValue('terminal-2');
    const getOrCreateSession = jest.fn().mockResolvedValue({
      windowId: 'terminal-2',
      sessionId: 'code-session-2',
    });
    const sendInput = jest.fn().mockResolvedValue(undefined);

    jest.spyOn(tool as any, 'getAdapter').mockReturnValue(adapter);
    jest.spyOn(tool as any, 'getTerminalService').mockReturnValue({
      generateTerminalId,
      getOrCreateSession,
      sendInput,
      hasLiveSession: jest.fn(),
      getTerminalBacklog: jest.fn(),
      getSession: jest.fn(),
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

    const generateTerminalId = jest.fn().mockReturnValue('terminal-3');
    const getOrCreateSession = jest.fn().mockResolvedValue({
      windowId: 'terminal-3',
      sessionId: 'session-root-123',
    });
    const sendInput = jest.fn().mockResolvedValue(undefined);
    const hasLiveSession = jest.fn().mockReturnValue(false);
    const getTerminalBacklog = jest.fn().mockReturnValue('Check session id passthrough.');
    const getSession = jest.fn().mockReturnValue({ lastExitCode: 0 });

    jest.spyOn(tool as any, 'getAdapter').mockReturnValue(adapter);
    jest.spyOn(tool as any, 'getTerminalService').mockReturnValue({
      generateTerminalId,
      getOrCreateSession,
      sendInput,
      hasLiveSession,
      getTerminalBacklog,
      getSession,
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

  it('waits for oneshot terminal completion before returning', async () => {
    const tool = new CodeTool();
    const adapter = createMockAdapter(() => undefined);

    const generateTerminalId = jest.fn().mockReturnValue('terminal-wait');
    const getOrCreateSession = jest.fn().mockResolvedValue({
      windowId: 'terminal-wait',
      sessionId: 'code-session-wait',
    });
    const sendInput = jest.fn().mockResolvedValue(undefined);
    const hasLiveSession = jest
      .fn()
      .mockReturnValueOnce(true)
      .mockReturnValueOnce(true)
      .mockReturnValue(false);
    const getTerminalBacklog = jest
      .fn()
      .mockReturnValue('Investigated LinkedIn tool\nImplemented OAuth bridge\nValidation passed');
    const getSession = jest.fn().mockReturnValue({ lastExitCode: 0 });

    jest.spyOn(tool as any, 'getAdapter').mockReturnValue(adapter);
    jest.spyOn(tool as any, 'sleep').mockResolvedValue(undefined);
    jest.spyOn(tool as any, 'getTerminalService').mockReturnValue({
      generateTerminalId,
      getOrCreateSession,
      sendInput,
      hasLiveSession,
      getTerminalBacklog,
      getSession,
    });

    const result = await tool.execute(
      {
        action: 'launch',
        provider: 'codex',
        projectPath,
        oneshot: true,
        task: 'Finish the implementation and validation.',
      },
      { agentId: 'root-agent' } as any
    );

    expect(result.isError).toBe(false);
    expect(hasLiveSession).toHaveBeenCalledTimes(3);
    expect((result as any)._meta?.result?.completed).toBe(true);
    expect((result as any)._meta?.result?.outputPreview).toContain('Validation passed');
  });

  it('returns an error when oneshot terminal exits non-zero', async () => {
    const tool = new CodeTool();
    const adapter = createMockAdapter(() => undefined);

    const generateTerminalId = jest.fn().mockReturnValue('terminal-fail');
    const getOrCreateSession = jest.fn().mockResolvedValue({
      windowId: 'terminal-fail',
      sessionId: 'code-session-fail',
    });
    const sendInput = jest.fn().mockResolvedValue(undefined);
    const hasLiveSession = jest.fn().mockReturnValue(false);
    const getTerminalBacklog = jest
      .fn()
      .mockReturnValue('LinkedIn auth wiring failed\nTypeScript compile failed');
    const getSession = jest.fn().mockReturnValue({ lastExitCode: 2 });

    jest.spyOn(tool as any, 'getAdapter').mockReturnValue(adapter);
    jest.spyOn(tool as any, 'getTerminalService').mockReturnValue({
      generateTerminalId,
      getOrCreateSession,
      sendInput,
      hasLiveSession,
      getTerminalBacklog,
      getSession,
    });

    const result = await tool.execute(
      {
        action: 'launch',
        provider: 'codex',
        projectPath,
        oneshot: true,
        task: 'Try the change and report the terminal result.',
      },
      { agentId: 'root-agent' } as any
    );

    expect(result.isError).toBe(true);
    expect((result as any)._meta?.result?.exitCode).toBe(2);
    expect((result.content?.[0] as any)?.text).toContain('TypeScript compile failed');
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

  it('expands a tilde projectPath before validating and launching the code session', async () => {
    const tool = new CodeTool();
    const adapter = createMockAdapter(() => undefined);

    const generateTerminalId = jest.fn().mockReturnValue('terminal-tilde');
    const getOrCreateSession = jest.fn().mockResolvedValue({
      windowId: 'terminal-tilde',
      sessionId: 'code-session-tilde',
    });
    const sendInput = jest.fn().mockResolvedValue(undefined);
    const hasLiveSession = jest.fn().mockReturnValue(false);
    const getTerminalBacklog = jest.fn().mockReturnValue('Expanded home path');
    const getSession = jest.fn().mockReturnValue({ lastExitCode: 0 });

    jest.spyOn(tool as any, 'getAdapter').mockReturnValue(adapter);
    jest.spyOn(PathManager, 'expandTilde').mockReturnValue(projectPath);
    jest.spyOn(tool as any, 'getTerminalService').mockReturnValue({
      generateTerminalId,
      getOrCreateSession,
      sendInput,
      hasLiveSession,
      getTerminalBacklog,
      getSession,
    });

    const result = await tool.execute(
      {
        action: 'launch',
        provider: 'codex',
        projectPath: '~/Projects/aglit-ai',
        oneshot: true,
        task: 'Verify tilde expansion before launch.',
      },
      { agentId: 'root-agent' } as any
    );

    expect(result.isError).toBe(false);
    expect(PathManager.expandTilde).toHaveBeenCalledWith('~/Projects/aglit-ai');
    expect(getOrCreateSession).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        windowId: 'terminal-tilde',
        workingDirectory: path.resolve(projectPath),
      }),
      'root-agent'
    );
  });
});
