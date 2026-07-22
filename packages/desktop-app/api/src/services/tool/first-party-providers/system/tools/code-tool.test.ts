/// <reference types="jest" />
import 'reflect-metadata';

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

import { CodeTool, resolveCodeCallerSessionPath } from './code-tool';

const createMockAdapter = (): jest.Mocked<ProviderAdapter> => {
  const sanitizeArgs = jest.fn(
    (providerArgs: string[], prompt?: string): SanitizedArgs => ({
      cliArgs: providerArgs,
      isInteractive: prompt === undefined,
      interactivePreferred: true,
      promptText: prompt,
    })
  );

  const getCommandSpec = jest.fn(
    async (_nodeExecutable: string, sanitized: SanitizedArgs): Promise<CommandSpec> => ({
      commandExecutable: 'codex',
      commandArgs: sanitized.cliArgs,
    })
  );

  return {
    provider: 'codex',
    displayName: 'Codex',
    isPaidPlan: jest.fn(() => false),
    getPlanInfo: jest.fn(() => ({ isPaidPlan: false, priority: 0 })),
    sanitizeArgs,
    getCommandSpec,
    buildConfig: jest.fn(() => ''),
    writeConfigToHost: jest.fn((_params: HostConfigParams) => undefined),
    buildEnvironment: jest.fn((_context: EnvironmentContext) => ({
      AGLIT_PROXY_DUMMY_TOKEN: 'test-model-proxy-token',
    })),
    prepareSession: jest.fn(
      (
        _agentId: string,
        _sessionId: string,
        _sessionPath: string,
        _workingDirectory: string,
        _context?: unknown
      ) => undefined
    ),
    generateServerName: jest.fn((_agentId: string) => 'aglit-test'),
    attachImage: jest.fn(
      (_imagePath: string, _mimeType: string, sanitizedArgs: SanitizedArgs): SanitizedArgs =>
        sanitizedArgs
    ),
    buildStdinContent: jest.fn(() => null),
    handleStdoutChunk: jest.fn(() => undefined),
  } as unknown as jest.Mocked<ProviderAdapter>;
};

describe('CodeTool', () => {
  let projectPath: string;
  let originalPublicApiAccessToken: string | undefined;

  beforeEach(() => {
    originalPublicApiAccessToken = process.env.AGLIT_PUBLIC_API_ACCESS_TOKEN;
    process.env.AGLIT_PUBLIC_API_ACCESS_TOKEN = 'test-model-proxy-token';
    projectPath = fs.mkdtempSync(path.join(os.tmpdir(), 'code-tool-test-'));
    jest
      .spyOn(PathManager, 'getMCPStandalonePath')
      .mockReturnValue(path.join(projectPath, 'mcp-stdio-server.js'));
  });

  afterEach(() => {
    if (originalPublicApiAccessToken === undefined) {
      delete process.env.AGLIT_PUBLIC_API_ACCESS_TOKEN;
    } else {
      process.env.AGLIT_PUBLIC_API_ACCESS_TOKEN = originalPublicApiAccessToken;
    }
    jest.restoreAllMocks();
    jest.useRealTimers();
    fs.rmSync(projectPath, { recursive: true, force: true });
  });

  it('prefers the canonical agent-scoped session when a compatibility duplicate exists', () => {
    const userDataPath = path.join(projectPath, 'user-data');
    const agentSessionPath = path.join(
      userDataPath,
      'agents',
      'aglit-agle-agent',
      'sessions',
      'session-1'
    );
    fs.mkdirSync(agentSessionPath, { recursive: true });
    fs.mkdirSync(path.join(userDataPath, 'sessions', 'session-1'), { recursive: true });

    expect(
      resolveCodeCallerSessionPath({
        userDataPath,
        agentId: 'aglit-agle-agent',
        sessionId: 'session-1',
      })
    ).toBe(agentSessionPath);
  });

  it('falls back to top-level storage for legacy sessions without an agent-scoped path', () => {
    const userDataPath = path.join(projectPath, 'user-data');
    const topLevelSessionPath = path.join(userDataPath, 'sessions', 'session-1');
    fs.mkdirSync(topLevelSessionPath, { recursive: true });

    expect(
      resolveCodeCallerSessionPath({
        userDataPath,
        agentId: 'root-agent',
        sessionId: 'session-1',
      })
    ).toBe(topLevelSessionPath);
  });

  it('defaults to an isolated no-tools MCP context while keeping the terminal in the caller session', async () => {
    const tool = new CodeTool();
    const adapter = createMockAdapter();

    const getOrCreateSession = jest.fn().mockResolvedValue({
      windowId: 'terminal-1',
      sessionId: 'caller-session',
    });

    jest.spyOn(tool as any, 'getAdapter').mockReturnValue(adapter);
    jest.spyOn(tool as any, 'ensureIsolatedCodeAgent').mockReturnValue('code-agent-codex-test');
    jest.spyOn(tool as any, 'ensureSessionAutoApprove').mockResolvedValue(true);
    jest.spyOn(tool as any, 'getTerminalService').mockReturnValue({
      generateTerminalId: jest.fn().mockReturnValue('terminal-1'),
      getOrCreateSession,
      sendInput: jest.fn().mockResolvedValue(undefined),
      hasLiveSession: jest.fn().mockReturnValue(false),
      getTerminalBacklog: jest.fn().mockReturnValue('Implemented change\nTests passed'),
      getSession: jest.fn().mockReturnValue({ lastExitCode: 0 }),
    });

    const result = await tool.execute(
      {
        action: 'launch',
        provider: 'codex',
        projectPath,
        task: 'Implement the requested change.',
      },
      { agentId: 'root-agent', sessionId: 'caller-session' } as any
    );

    expect(result.isError).toBe(false);
    expect(adapter.buildEnvironment).toHaveBeenCalledWith(
      expect.objectContaining({
        agentId: 'code-agent-codex-test',
        sessionId: expect.stringMatching(/^code-codex-/),
      })
    );
    expect(adapter.prepareSession).toHaveBeenCalledWith(
      'code-agent-codex-test',
      expect.stringMatching(/^code-codex-/),
      path.resolve(projectPath),
      path.resolve(projectPath),
      expect.objectContaining({
        env: expect.objectContaining({
          AGLIT_AUTO_APPROVE_TOOLS: '1',
          AGLIT_CODEX_NATIVE_SEARCH_ENABLED: '1',
          AGLIT_CODEX_NATIVE_SEARCH_WORKSPACE_PATH: path.resolve(projectPath),
        }),
      })
    );
    expect(adapter.sanitizeArgs).toHaveBeenCalledWith(
      expect.arrayContaining(['--aglit-enable-native-search-tools']),
      expect.any(String)
    );
    expect(adapter.handleStdoutChunk).toHaveBeenCalledWith(
      expect.objectContaining({ raw: expect.stringContaining('Implemented change') }),
      expect.objectContaining({
        agentId: 'root-agent',
        sessionId: 'caller-session',
      })
    );
    expect(getOrCreateSession).toHaveBeenCalledWith(
      'caller-session',
      expect.objectContaining({
        windowId: 'terminal-1',
        workingDirectory: path.resolve(projectPath),
      }),
      'root-agent'
    );

    const payload = (result as any)._meta?.result;
    expect(payload?.inheritTools).toBe(false);
    expect(payload?.toolContextMode).toBe('isolated');
    expect(payload?.autoApproveToolsEnabled).toBe(true);
    expect(payload?.codeSessionId).toMatch(/^code-codex-/);
    expect(payload?.hint).toBeUndefined();
  });

  it('reuses the caller MCP context when inheritTools=true', async () => {
    const tool = new CodeTool();
    const adapter = createMockAdapter();

    jest.spyOn(tool as any, 'getAdapter').mockReturnValue(adapter);
    jest.spyOn(tool as any, 'ensureRootAgentAutoApprove').mockResolvedValue(true);
    jest.spyOn(tool as any, 'getTerminalService').mockReturnValue({
      generateTerminalId: jest.fn().mockReturnValue('terminal-2'),
      getOrCreateSession: jest.fn().mockResolvedValue({
        windowId: 'terminal-2',
        sessionId: 'root-session',
      }),
      sendInput: jest.fn().mockResolvedValue(undefined),
      hasLiveSession: jest.fn().mockReturnValue(false),
      getTerminalBacklog: jest.fn().mockReturnValue('Autonomous run finished'),
      getSession: jest.fn().mockReturnValue({ lastExitCode: 0 }),
    });

    const result = await tool.execute(
      {
        action: 'launch',
        provider: 'codex',
        projectPath,
        task: 'Implement the requested change.',
        inheritTools: true,
      },
      { agentId: 'root-agent', sessionId: 'root-session' } as any
    );

    expect(result.isError).toBe(false);
    expect(adapter.buildEnvironment).toHaveBeenCalledWith(
      expect.objectContaining({
        agentId: 'root-agent',
        sessionId: 'root-session',
      })
    );

    const payload = (result as any)._meta?.result;
    expect(payload?.inheritTools).toBe(true);
    expect(payload?.toolContextMode).toBe('inherited');
    expect(payload?.autoApproveToolsEnabled).toBe(true);
    expect(payload?.codeSessionId).toBe('root-session');
  });

  it('captures explicit worktree, PR URL, and proof markers from oneshot output', async () => {
    const tool = new CodeTool();
    const adapter = createMockAdapter();

    jest.spyOn(tool as any, 'getAdapter').mockReturnValue(adapter);
    jest.spyOn(tool as any, 'ensureIsolatedCodeAgent').mockReturnValue('code-agent-codex-test');
    jest.spyOn(tool as any, 'getTerminalService').mockReturnValue({
      generateTerminalId: jest.fn().mockReturnValue('terminal-evidence'),
      getOrCreateSession: jest.fn().mockResolvedValue({
        windowId: 'terminal-evidence',
        sessionId: 'caller-session',
      }),
      sendInput: jest.fn().mockResolvedValue(undefined),
      hasLiveSession: jest.fn().mockReturnValue(false),
      getTerminalBacklog: jest
        .fn()
        .mockReturnValue(
          [
            'Done.',
            'AGLIT_WORKTREE_PATH=/tmp/aglit-worktrees/stock-feature',
            'AGLIT_PR_URL=https://github.com/Aglit-AI/aglit-ai/pull/1234',
            'AGLIT_PROOF_PATH=/tmp/aglit-worktrees/stock-feature/docs/proof.md',
          ].join('\n')
        ),
      getSession: jest.fn().mockReturnValue({ lastExitCode: 0 }),
    });

    const result = await tool.execute(
      {
        action: 'launch',
        provider: 'codex',
        projectPath,
        task: 'Implement feature and open PR.',
      },
      { agentId: 'root-agent', sessionId: 'caller-session' } as any
    );

    expect(result.isError).toBe(false);
    const payload = (result as any)._meta?.result;
    expect(payload?.worktreePath).toBe('/tmp/aglit-worktrees/stock-feature');
    expect(payload?.pullRequestUrl).toBe('https://github.com/Aglit-AI/aglit-ai/pull/1234');
    expect(payload?.proofPath).toBe('/tmp/aglit-worktrees/stock-feature/docs/proof.md');
  });

  it('fails Codex launches clearly when no model proxy token is available', async () => {
    delete process.env.AGLIT_PUBLIC_API_ACCESS_TOKEN;
    delete process.env.AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY;
    const tool = new CodeTool();
    const adapter = createMockAdapter();
    adapter.buildEnvironment.mockReturnValue({});

    jest.spyOn(tool as any, 'getAdapter').mockReturnValue(adapter);
    jest.spyOn(tool as any, 'ensureIsolatedCodeAgent').mockReturnValue('code-agent-codex-test');
    jest.spyOn(tool as any, 'ensureSessionAutoApprove').mockResolvedValue(true);
    jest.spyOn(tool as any, 'getStorageManager').mockReturnValue({
      get: jest.fn().mockResolvedValue({ userSessions: {} }),
    });
    const terminalService = {
      generateTerminalId: jest.fn().mockReturnValue('terminal-missing-proxy'),
      getOrCreateSession: jest.fn(),
      sendInput: jest.fn(),
      hasLiveSession: jest.fn().mockReturnValue(false),
      getTerminalBacklog: jest.fn().mockReturnValue(''),
      getSession: jest.fn().mockReturnValue({ lastExitCode: 0 }),
    };
    jest.spyOn(tool as any, 'getTerminalService').mockReturnValue(terminalService);

    const result = await tool.execute(
      {
        action: 'launch',
        provider: 'codex',
        projectPath,
        task: 'Implement the requested change.',
      },
      { agentId: 'root-agent', sessionId: 'caller-session' } as any
    );

    expect(result.isError).toBe(true);
    expect(JSON.stringify(result)).toContain('Codex code sessions require the Aglit model proxy');
    expect(adapter.prepareSession).not.toHaveBeenCalled();
    expect(terminalService.getOrCreateSession).not.toHaveBeenCalled();
  });
});
