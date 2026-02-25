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

    expect(config.projects?.[repoRoot]).toBeDefined();
    expect(config.projects?.[sessionPath]).toBeUndefined();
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

    expect(config.projects?.[path.resolve(hostHomeDir)]).toBeDefined();
    expect(config.projects?.[sessionPath]).toBeUndefined();
  });
});
