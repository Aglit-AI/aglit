/// <reference types="jest" />

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ReadableStream as NodeReadableStream } from 'stream/web';
import {
  MessageChannel as WorkerMessageChannel,
  MessagePort as WorkerMessagePort,
} from 'worker_threads';

if (typeof (globalThis as any).ReadableStream === 'undefined') {
  (globalThis as any).ReadableStream = NodeReadableStream as any;
}
if (typeof (globalThis as any).MessagePort === 'undefined') {
  (globalThis as any).MessagePort = WorkerMessagePort as any;
}
if (typeof (globalThis as any).MessageChannel === 'undefined') {
  (globalThis as any).MessageChannel = WorkerMessageChannel as any;
}

const { ClaudeAdapter } = require('./claude-adapter');
const originalClaudeEffort = process.env.AGLIT_CLAUDE_EFFORT;

const expectedClaudeProjectKey = (targetPath: string): string => {
  const resolved = path.resolve(targetPath);
  return process.platform === 'win32' ? resolved.replace(/\\/g, '/') : resolved;
};

const createContext = (overrides: Partial<any> = {}) => {
  const context: any = {
    agentId: 'agent-test',
    sessionId: 'session-test',
    sessionPath: '/tmp/session-test',
    toolUseDir: '/tmp/session-test/tool-use',
    conversationLogPath: '/tmp/session-test/conversation.jsonl',
    safeWrite: jest.fn(),
    logAssistantMessage: jest.fn(),
    appendAssistantOutput: jest.fn(),
    getAssistantOutput: () => '',
    requestAbortDueToToolError: jest.fn(),
    verboseLog: jest.fn(),
    runtimeState: {},
    exitSignal: null,
    ...overrides,
  };
  return context;
};

beforeEach(() => {
  delete (globalThis as any).__claudeAdapterCache__;
  if (originalClaudeEffort === undefined) {
    delete process.env.AGLIT_CLAUDE_EFFORT;
  } else {
    process.env.AGLIT_CLAUDE_EFFORT = originalClaudeEffort;
  }
});

describe('ClaudeAdapter sanitizeArgs effort', () => {
  it('defaults Claude effort to low', () => {
    delete process.env.AGLIT_CLAUDE_EFFORT;
    const adapter = new ClaudeAdapter();

    const sanitized = adapter.sanitizeArgs([], 'hello');

    expect(sanitized.cliArgs).toContain('--effort');
    expect(sanitized.cliArgs).toContain('low');
  });

  it('preserves an explicit Claude effort override', () => {
    process.env.AGLIT_CLAUDE_EFFORT = 'high';
    const adapter = new ClaudeAdapter();

    const sanitized = adapter.sanitizeArgs(['--effort', 'medium'], 'hello');

    const effortIndex = sanitized.cliArgs.indexOf('--effort');
    expect(effortIndex).toBeGreaterThanOrEqual(0);
    expect(sanitized.cliArgs[effortIndex + 1]).toBe('medium');
    expect(sanitized.cliArgs.filter(arg => arg === '--effort')).toHaveLength(1);
  });
});

describe('ClaudeAdapter auth error detection', () => {
  it('emits provider_error with status=401 when an auth-expired error is observed', () => {
    const adapter = new ClaudeAdapter();
    const context = createContext();

    adapter.handleInvocationStart?.({ prompt: '' }, context);

    adapter.handleInvocationEvent?.(
      {
        type: 'assistant',
        message: {
          content: [
            {
              type: 'text',
              text: 'API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"OAuth token has expired. Please obtain a new token or refresh your existing token."}} · Please run /login',
            },
          ],
        },
      },
      context
    );

    const result = adapter.handleProcessExit(context);
    expect(result?.providerEvent?.type).toBe('provider_error');
    expect((result?.providerEvent?.details as any)?.status).toBe(401);
    expect(result?.providerEvent?.message).toContain('Claude');
    expect(result?.providerEvent?.message.toLowerCase()).toContain('log in');
  });

  it('does not emit auth provider_error when the process was killed (user stop)', () => {
    const adapter = new ClaudeAdapter();
    const context = createContext({ exitSignal: 'SIGTERM' });

    adapter.handleInvocationStart?.({ prompt: '' }, context);

    adapter.handleInvocationEvent?.(
      {
        type: 'assistant',
        message: { content: [{ type: 'text', text: 'API Error: 401 ... Please run /login' }] },
      },
      context
    );

    const result = adapter.handleProcessExit(context);
    expect(result).toBeUndefined();
  });

  it('does not treat ordinary assistant text mentioning 401 as auth required', () => {
    const adapter = new ClaudeAdapter();
    const context = createContext();

    adapter.handleInvocationStart?.({ prompt: '' }, context);

    adapter.handleInvocationEvent?.(
      {
        type: 'assistant',
        message: {
          content: [
            {
              type: 'text',
              text: 'HTTP 401 means unauthorized; here is what it implies for APIs.',
            },
          ],
        },
      },
      context
    );

    const result = adapter.handleProcessExit(context);
    expect(result).toBeUndefined();
  });

  it('captures auth errors from stderr output', () => {
    const adapter = new ClaudeAdapter();
    const context = createContext();

    adapter.handleInvocationStart?.({ prompt: '' }, context);
    adapter.handleStderrChunk?.(
      {
        raw: 'API Error: 401 ... Please run /login',
        stripped: 'API Error: 401 ... Please run /login',
      },
      context
    );

    const result = adapter.handleProcessExit(context);
    expect(result?.providerEvent?.type).toBe('provider_error');
    expect((result?.providerEvent?.details as any)?.status).toBe(401);
  });

  it('does not emit assistant text for account verification errors', () => {
    const adapter = new ClaudeAdapter();
    const context = createContext();

    adapter.handleInvocationStart?.({ prompt: '' }, context);

    adapter.handleInvocationEvent?.(
      {
        type: 'assistant',
        message: {
          content: [
            {
              type: 'text',
              text: 'Account verification required. Please verify your account before continuing.',
            },
          ],
        },
      },
      context
    );

    const result = adapter.handleProcessExit(context);
    expect(context.appendAssistantOutput).not.toHaveBeenCalled();
    expect(context.logAssistantMessage).not.toHaveBeenCalled();
    expect(result?.providerEvent?.type).toBe('provider_error');
    expect(result?.providerEvent?.message.toLowerCase()).toContain('verification');
  });
});

describe('ClaudeAdapter config project resolution', () => {
  it('uses git root as the Claude project key when working directory is inside a repo', () => {
    const adapter = new ClaudeAdapter();
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-adapter-git-'));
    const repoRoot = path.join(tempRoot, 'repo');
    const workingDirectory = path.join(repoRoot, 'nested', 'workspace');
    const sessionPath = path.join(tempRoot, 'sessions', 'session-1');
    const configDir = path.join(tempRoot, 'config');

    fs.mkdirSync(path.join(repoRoot, '.git'), { recursive: true });
    fs.mkdirSync(workingDirectory, { recursive: true });
    fs.mkdirSync(sessionPath, { recursive: true });
    fs.mkdirSync(configDir, { recursive: true });

    const env = {
      CLAUDE_CONFIG_DIR: configDir,
      AGLIT_WORKING_DIRECTORY: workingDirectory,
      SERVER_PORT: '49217',
    };
    const config = adapter.buildConfig({
      agentId: 'root-agent',
      sessionId: 'session-1',
      commandPath: '/tmp/mcp-stdio-server.js',
      projectPath: sessionPath,
      hostHomeDir: '/Users/fallback-home',
      env,
    }) as any;

    expect(config.projects?.[expectedClaudeProjectKey(repoRoot)]).toBeDefined();
    expect(config.projects?.[expectedClaudeProjectKey(sessionPath)]).toBeDefined();
  });

  it('falls back to host home as Claude project key for non-repo working directories', () => {
    const adapter = new ClaudeAdapter();
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-adapter-home-'));
    const workingDirectory = path.join(tempRoot, 'non-repo', 'workspace');
    const sessionPath = path.join(tempRoot, 'sessions', 'session-2');
    const configDir = path.join(tempRoot, 'config');
    const hostHomeDir = path.join(tempRoot, 'home');

    fs.mkdirSync(workingDirectory, { recursive: true });
    fs.mkdirSync(sessionPath, { recursive: true });
    fs.mkdirSync(configDir, { recursive: true });
    fs.mkdirSync(hostHomeDir, { recursive: true });

    const config = adapter.buildConfig({
      agentId: 'root-agent',
      sessionId: 'session-2',
      commandPath: '/tmp/mcp-stdio-server.js',
      projectPath: sessionPath,
      hostHomeDir,
      env: {
        CLAUDE_CONFIG_DIR: configDir,
        AGLIT_WORKING_DIRECTORY: workingDirectory,
        SERVER_PORT: '49217',
      },
    }) as any;

    expect(config.projects?.[expectedClaudeProjectKey(hostHomeDir)]).toBeDefined();
    expect(config.projects?.[expectedClaudeProjectKey(sessionPath)]).toBeDefined();
  });

  it('prunes stale aglit MCP servers from project config entries', () => {
    const adapter = new ClaudeAdapter();
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-adapter-project-prune-'));
    const workingDirectory = path.join(tempRoot, 'non-repo', 'workspace');
    const sessionPath = path.join(tempRoot, 'sessions', 'session-3');
    const configDir = path.join(tempRoot, 'config');
    const hostHomeDir = path.join(tempRoot, 'home');
    const serverName = adapter.generateServerName('root-agent', { SERVER_PORT: '49217' });

    fs.mkdirSync(workingDirectory, { recursive: true });
    fs.mkdirSync(sessionPath, { recursive: true });
    fs.mkdirSync(configDir, { recursive: true });
    fs.mkdirSync(hostHomeDir, { recursive: true });

    fs.writeFileSync(
      path.join(configDir, '.claude.json'),
      JSON.stringify(
        {
          projects: {
            [expectedClaudeProjectKey(hostHomeDir)]: {
              mcpServers: {
                'aglit-stale-server': { type: 'stdio', command: 'node', args: ['old-home.js'] },
                'third-party-server': {
                  type: 'stdio',
                  command: 'node',
                  args: ['third-home.js'],
                },
              },
              enabledMcpServers: ['aglit-stale-server', 'third-party-server'],
              enabledMcpjsonServers: ['aglit-stale-server'],
              disabledMcpServers: ['aglit-stale-server', 'disabled-third-party'],
              disabledMcpjsonServers: ['aglit-stale-server'],
            },
            [expectedClaudeProjectKey(sessionPath)]: {
              mcpServers: {
                'aglit-other-server': {
                  type: 'stdio',
                  command: 'node',
                  args: ['old-session.js'],
                },
              },
              enabledMcpServers: ['aglit-other-server'],
              enabledMcpjsonServers: ['aglit-other-server'],
              disabledMcpServers: ['aglit-other-server'],
              disabledMcpjsonServers: ['aglit-other-server'],
            },
          },
        },
        null,
        2
      ),
      'utf8'
    );

    const config = adapter.buildConfig({
      agentId: 'root-agent',
      sessionId: 'session-3',
      commandPath: '/tmp/mcp-stdio-server.js',
      projectPath: sessionPath,
      hostHomeDir,
      env: {
        CLAUDE_CONFIG_DIR: configDir,
        AGLIT_WORKING_DIRECTORY: workingDirectory,
        SERVER_PORT: '49217',
      },
    }) as any;

    const homeProject = config.projects?.[expectedClaudeProjectKey(hostHomeDir)];
    expect(homeProject?.mcpServers?.['aglit-stale-server']).toBeUndefined();
    expect(homeProject?.mcpServers?.['aglit-other-server']).toBeUndefined();
    expect(homeProject?.mcpServers?.['third-party-server']).toBeDefined();
    expect(homeProject?.mcpServers?.[serverName]).toBeDefined();
    expect(homeProject?.enabledMcpServers).toEqual(
      expect.arrayContaining(['third-party-server', serverName])
    );
    expect(homeProject?.enabledMcpServers).not.toEqual(
      expect.arrayContaining(['aglit-stale-server', 'aglit-other-server'])
    );
    expect(homeProject?.enabledMcpjsonServers).toEqual([serverName]);
    expect(homeProject?.disabledMcpServers).toEqual(['disabled-third-party']);
    expect(homeProject?.disabledMcpjsonServers).toEqual([]);

    const sessionProject = config.projects?.[expectedClaudeProjectKey(sessionPath)];
    expect(sessionProject?.mcpServers?.['aglit-stale-server']).toBeUndefined();
    expect(sessionProject?.mcpServers?.['aglit-other-server']).toBeUndefined();
    expect(sessionProject?.mcpServers?.[serverName]).toBeDefined();
    expect(sessionProject?.enabledMcpServers).toEqual([serverName]);
    expect(sessionProject?.enabledMcpjsonServers).toEqual([serverName]);
    expect(sessionProject?.disabledMcpServers).toEqual([]);
    expect(sessionProject?.disabledMcpjsonServers).toEqual([]);
  });
});

describe('ClaudeAdapter keychain sync safety', () => {
  it('does not overwrite usable local credentials with keychain credentials', () => {
    const adapter = new ClaudeAdapter();
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-adapter-credentials-'));
    const configDir = path.join(tempRoot, 'config');
    const sessionPath = path.join(tempRoot, 'sessions', 'session-1');
    const workingDirectory = path.join(tempRoot, 'workspace');

    fs.mkdirSync(configDir, { recursive: true });
    fs.mkdirSync(sessionPath, { recursive: true });
    fs.mkdirSync(workingDirectory, { recursive: true });

    const credentialsPath = path.join(configDir, '.credentials.json');
    const localCredentials = {
      claudeAiOauth: {
        accessToken: 'local-fresh-access-token',
        refreshToken: 'local-refresh-token',
      },
    };
    fs.writeFileSync(credentialsPath, JSON.stringify(localCredentials), 'utf8');

    const keychainSpy = jest.spyOn(adapter as any, 'getKeychainCredentials').mockReturnValue(
      JSON.stringify({
        claudeAiOauth: {
          accessToken: 'stale-keychain-token',
          expiresAt: Date.now() - 60_000,
        },
      })
    );

    adapter.writeConfigToHost({
      agentId: 'root-agent',
      sessionId: 'session-1',
      sessionPath,
      mcpStandalonePath: '/tmp/mcp-stdio-server.js',
      appPath: '/tmp/aglit-app',
      hostHomeDir: tempRoot,
      env: {
        CLAUDE_CONFIG_DIR: configDir,
        AGLIT_WORKING_DIRECTORY: workingDirectory,
        SERVER_PORT: '49217',
      },
    });

    const after = JSON.parse(fs.readFileSync(credentialsPath, 'utf8'));
    expect(after?.claudeAiOauth?.accessToken).toBe('local-fresh-access-token');
    expect(keychainSpy).not.toHaveBeenCalled();
  });

  it('forces fresh keychain fetch when local credentials are expired', () => {
    const adapter = new ClaudeAdapter();
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-adapter-credentials-'));
    const configDir = path.join(tempRoot, 'config');
    const sessionPath = path.join(tempRoot, 'sessions', 'session-2');
    const workingDirectory = path.join(tempRoot, 'workspace');

    fs.mkdirSync(configDir, { recursive: true });
    fs.mkdirSync(sessionPath, { recursive: true });
    fs.mkdirSync(workingDirectory, { recursive: true });

    const credentialsPath = path.join(configDir, '.credentials.json');
    fs.writeFileSync(
      credentialsPath,
      JSON.stringify({
        claudeAiOauth: {
          accessToken: 'expired-local-token',
          expiresAt: Date.now() - 60_000,
        },
      }),
      'utf8'
    );

    const keychainSpy = jest.spyOn(adapter as any, 'getKeychainCredentials').mockReturnValue(null);

    adapter.writeConfigToHost({
      agentId: 'root-agent',
      sessionId: 'session-2',
      sessionPath,
      mcpStandalonePath: '/tmp/mcp-stdio-server.js',
      appPath: '/tmp/aglit-app',
      hostHomeDir: tempRoot,
      env: {
        CLAUDE_CONFIG_DIR: configDir,
        AGLIT_WORKING_DIRECTORY: workingDirectory,
        SERVER_PORT: '49217',
      },
    });

    expect(keychainSpy).toHaveBeenCalledWith(expect.objectContaining({ forceRefresh: true }));
  });

  it('repairs corrupted local credentials after auth failure once OAuth refreshes keychain', () => {
    const adapter = new ClaudeAdapter();
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-adapter-credentials-'));
    const configDir = path.join(tempRoot, 'config');
    const sessionPath = path.join(tempRoot, 'sessions', 'session-3');
    const workingDirectory = path.join(tempRoot, 'workspace');

    fs.mkdirSync(configDir, { recursive: true });
    fs.mkdirSync(sessionPath, { recursive: true });
    fs.mkdirSync(workingDirectory, { recursive: true });

    const credentialsPath = path.join(configDir, '.credentials.json');
    fs.writeFileSync(
      credentialsPath,
      JSON.stringify({
        claudeAiOauth: {
          accessToken: 'corrupted-local-token',
          refreshToken: 'corrupted-local-refresh',
          expiresAt: Date.now() + 60 * 60 * 1000,
        },
      }),
      'utf8'
    );

    const authContext = createContext({ sessionId: 'session-3' });
    adapter.handleInvocationStart?.({ prompt: '' }, authContext);
    adapter.handleInvocationEvent?.(
      {
        type: 'assistant',
        message: {
          content: [
            {
              type: 'text',
              text: 'API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"OAuth token has expired. Please run /login"}}',
            },
          ],
        },
      },
      authContext
    );
    const exitResult = adapter.handleProcessExit(authContext);
    expect(exitResult?.providerEvent?.type).toBe('provider_error');
    expect((exitResult?.providerEvent?.details as any)?.status).toBe(401);

    const keychainSpy = jest.spyOn(adapter as any, 'getKeychainCredentials').mockReturnValue(
      JSON.stringify({
        claudeAiOauth: {
          accessToken: 'fresh-token-after-oauth',
          refreshToken: 'fresh-refresh-after-oauth',
          expiresAt: Date.now() + 2 * 60 * 60 * 1000,
        },
      })
    );

    adapter.writeConfigToHost({
      agentId: 'root-agent',
      sessionId: 'session-3',
      sessionPath,
      mcpStandalonePath: '/tmp/mcp-stdio-server.js',
      appPath: '/tmp/aglit-app',
      hostHomeDir: tempRoot,
      env: {
        CLAUDE_CONFIG_DIR: configDir,
        AGLIT_WORKING_DIRECTORY: workingDirectory,
        SERVER_PORT: '49217',
      },
    });

    expect(keychainSpy).toHaveBeenCalledWith(expect.objectContaining({ forceRefresh: true }));
    const after = JSON.parse(fs.readFileSync(credentialsPath, 'utf8'));
    expect(after?.claudeAiOauth?.accessToken).toBe('fresh-token-after-oauth');
    expect(after?.claudeAiOauth?.refreshToken).toBe('fresh-refresh-after-oauth');
  });
});

describe('ClaudeAdapter settings MCP registration', () => {
  it('registers MCP server in settings.json', () => {
    const adapter = new ClaudeAdapter();
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-adapter-settings-'));
    const configDir = path.join(tempRoot, 'config');
    const sessionPath = path.join(tempRoot, 'sessions', 'session-1');
    const workingDirectory = path.join(tempRoot, 'workspace');
    const settingsPath = path.join(configDir, 'settings.json');

    fs.mkdirSync(configDir, { recursive: true });
    fs.mkdirSync(sessionPath, { recursive: true });
    fs.mkdirSync(workingDirectory, { recursive: true });

    const env = {
      CLAUDE_CONFIG_DIR: configDir,
      AGLIT_WORKING_DIRECTORY: workingDirectory,
      SERVER_PORT: '49217',
    };

    adapter.writeConfigToHost({
      agentId: 'root-agent',
      sessionId: 'session-1',
      sessionPath,
      mcpStandalonePath: '/tmp/mcp-stdio-server.js',
      appPath: '/tmp/aglit-app',
      hostHomeDir: tempRoot,
      env,
    });

    const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    const serverName = adapter.generateServerName('root-agent', env);
    const registered = settings?.mcpServers?.[serverName];

    expect(registered).toBeDefined();
    expect(registered.type).toBe('stdio');
    expect(Array.isArray(registered.args)).toBe(true);
    expect(registered.args).toContain('--session-id');
    expect(registered.args).toContain('session-1');
  });

  it('removes stale aglit MCP settings but keeps non-aglit servers', () => {
    const adapter = new ClaudeAdapter();
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-adapter-settings-'));
    const configDir = path.join(tempRoot, 'config');
    const sessionPath = path.join(tempRoot, 'sessions', 'session-2');
    const workingDirectory = path.join(tempRoot, 'workspace');
    const settingsPath = path.join(configDir, 'settings.json');

    fs.mkdirSync(configDir, { recursive: true });
    fs.mkdirSync(sessionPath, { recursive: true });
    fs.mkdirSync(workingDirectory, { recursive: true });

    fs.writeFileSync(
      settingsPath,
      JSON.stringify(
        {
          mcpServers: {
            'aglit-stale-server': { type: 'stdio', command: 'node', args: ['old.js'] },
            'third-party-server': { type: 'stdio', command: 'node', args: ['third.js'] },
          },
        },
        null,
        2
      ),
      'utf8'
    );

    const env = {
      CLAUDE_CONFIG_DIR: configDir,
      AGLIT_WORKING_DIRECTORY: workingDirectory,
      SERVER_PORT: '49217',
    };

    adapter.writeConfigToHost({
      agentId: 'root-agent',
      sessionId: 'session-2',
      sessionPath,
      mcpStandalonePath: '/tmp/mcp-stdio-server.js',
      appPath: '/tmp/aglit-app',
      hostHomeDir: tempRoot,
      env,
    });

    const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    const serverName = adapter.generateServerName('root-agent', env);

    expect(settings?.mcpServers?.['aglit-stale-server']).toBeUndefined();
    expect(settings?.mcpServers?.['third-party-server']).toBeDefined();
    expect(settings?.mcpServers?.[serverName]).toBeDefined();
  });
});
