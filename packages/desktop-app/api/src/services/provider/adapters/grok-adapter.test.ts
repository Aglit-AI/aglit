/// <reference types="jest" />

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { PathManager } from '../../../utils/path-manager';
import { applyGrokAglitProxyProcessEnv, GrokAdapter } from './grok-adapter';

const makeTempDir = (prefix: string): string => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

describe('GrokAdapter', () => {
  const originalGrokCliPath = process.env.AGLIT_GROK_CLI_PATH;

  beforeEach(() => {
    jest.spyOn(PathManager, 'getNodeExecutablePathShort').mockReturnValue('/usr/bin/node');
    jest.spyOn(PathManager, 'getShortPath').mockImplementation((value: string) => value);
    jest.spyOn(PathManager, 'getGrokCliPath').mockReturnValue('/usr/local/bin/grok');
    jest
      .spyOn(PathManager, 'getGrokHomeDir')
      .mockReturnValue(path.join(os.tmpdir(), 'aglit-grok-home'));
    jest
      .spyOn(PathManager, 'getUserDataPath')
      .mockReturnValue(path.join(os.tmpdir(), 'aglit-user-data'));
  });

  afterEach(() => {
    jest.restoreAllMocks();
    if (originalGrokCliPath === undefined) {
      delete process.env.AGLIT_GROK_CLI_PATH;
    } else {
      process.env.AGLIT_GROK_CLI_PATH = originalGrokCliPath;
    }
  });

  it('builds headless streaming-json args with auto-approve and native-tool denylist', () => {
    const adapter = new GrokAdapter();
    const sanitized = adapter.sanitizeArgs([], 'List available tools');

    expect(sanitized.isInteractive).toBe(false);
    expect(sanitized.cliArgs).toContain('--output-format');
    expect(sanitized.cliArgs).toContain('streaming-json');
    expect(sanitized.cliArgs).toContain('--always-approve');
    expect(sanitized.cliArgs).toContain('--permission-mode');
    expect(sanitized.cliArgs).toContain('bypassPermissions');
    expect(sanitized.cliArgs).toContain('--disallowed-tools');
    expect(sanitized.cliArgs).toContain('-p');
    expect(sanitized.cliArgs.at(-1)).toBe('List available tools');
  });

  it('writes session-scoped MCP config with desktop approvals', () => {
    const adapter = new GrokAdapter();
    const sessionPath = makeTempDir('grok-adapter-session-');
    const config = adapter.buildConfig({
      agentId: 'aglit-lucas-agent',
      sessionId: 'chat-test-session',
      commandPath: '/tmp/mcp-stdio-server.js',
      projectPath: sessionPath,
      env: {
        AGLIT_AUTO_APPROVE_TOOLS: '0',
        SERVER_PORT: '49217',
      },
    }) as string;

    expect(config).toContain('[mcp_servers."aglit-aglit-lucas-agent"]');
    expect(config).toContain('"--use-desktop-approvals"');
    expect(config).toContain('--agent-id');
    expect(config).toContain('aglit-lucas-agent');
    expect(config).toContain('--session-id');
    expect(config).toContain('chat-test-session');
    expect(config).toContain('[cli]');
    expect(config).toContain('auto_update = false');
    expect(config).not.toContain('[model.');
  });

  it('points Grok at the Aglit model proxy when a public proxy token is present', () => {
    const adapter = new GrokAdapter();
    const config = adapter.buildConfig({
      agentId: 'root-agent',
      sessionId: 'session-1',
      commandPath: '/tmp/mcp-stdio-server.js',
      projectPath: '/tmp/project',
      env: {
        AGLIT_PUBLIC_API_ACCESS_TOKEN: 'token',
        AGLIT_PUBLIC_MODEL_PROXY_BASE_URL: 'https://app.aglit.ai/api/models/v1',
        GROK_MODEL: 'grok-4.6',
      },
    }) as string;

    expect(config).toContain('[endpoints]');
    expect(config).toContain('models_base_url = "https://app.aglit.ai/api/models/v1"');
    expect(config).toContain('[model."grok-4.6"]');
    expect(config).toContain('base_url = "https://app.aglit.ai/api/models/v1"');
    expect(config).toContain('env_key = ["XAI_API_KEY", "AGLIT_PUBLIC_API_ACCESS_TOKEN"]');
    expect(config).toContain('api_backend = "responses"');
  });

  it('aliases the public proxy token onto XAI_API_KEY for Grok CLI auth', () => {
    const env = applyGrokAglitProxyProcessEnv({
      AGLIT_PUBLIC_API_ACCESS_TOKEN: 'token',
      AGLIT_PUBLIC_MODEL_PROXY_BASE_URL: 'https://app.aglit.ai/api/models/v1',
    });

    expect(env.XAI_API_KEY).toBe('token');
    expect(env.GROK_CODE_XAI_API_KEY).toBe('token');
    expect(env.GROK_MODELS_BASE_URL).toBe('https://app.aglit.ai/api/models/v1');
  });

  it('omits MCP servers when tools are disabled', () => {
    const adapter = new GrokAdapter();
    const config = adapter.buildConfig({
      agentId: 'root-agent',
      sessionId: 'session-1',
      commandPath: '/tmp/mcp-stdio-server.js',
      projectPath: '/tmp/project',
      env: {
        AGLIT_GROK_DISABLE_TOOLS: '1',
      },
    }) as string;

    expect(config).not.toContain('[mcp_servers.');
    expect(config).not.toContain('--use-desktop-approvals');
  });

  it('seeds auth.json into the session GROK_HOME', () => {
    const adapter = new GrokAdapter();
    const sessionPath = makeTempDir('grok-adapter-prepare-');
    const hostAuthDir = path.join(os.homedir(), '.grok');
    const hostAuthPath = path.join(hostAuthDir, 'auth.json');
    const hadHostAuth = fs.existsSync(hostAuthPath);

    if (!hadHostAuth) {
      fs.mkdirSync(hostAuthDir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(hostAuthPath, '{"test":true}', 'utf8');
    }

    try {
      adapter.prepareSession('agent-test', 'session-test', sessionPath, sessionPath);
      const seeded = path.join(sessionPath, '.grok-home', 'auth.json');
      expect(fs.existsSync(seeded)).toBe(true);
    } finally {
      if (!hadHostAuth && fs.existsSync(hostAuthPath)) {
        fs.rmSync(hostAuthPath, { force: true });
      }
      fs.rmSync(sessionPath, { recursive: true, force: true });
    }
  });

  it('clears session auth.json when the Aglit model proxy token is present', () => {
    const adapter = new GrokAdapter();
    const sessionPath = makeTempDir('grok-adapter-proxy-');
    const sessionAuth = path.join(sessionPath, '.grok-home', 'auth.json');
    fs.mkdirSync(path.dirname(sessionAuth), { recursive: true, mode: 0o700 });
    fs.writeFileSync(sessionAuth, '{"https://auth.x.ai":{"key":"stale"}}', 'utf8');

    try {
      adapter.prepareSession('agent-test', 'session-test', sessionPath, sessionPath, {
        env: { AGLIT_PUBLIC_API_ACCESS_TOKEN: 'token' },
      });
      expect(fs.existsSync(sessionAuth)).toBe(false);
    } finally {
      fs.rmSync(sessionPath, { recursive: true, force: true });
    }
  });

  it('streams text events and finalizes on end', () => {
    const adapter = new GrokAdapter();
    const output: string[] = [];
    const messages: string[] = [];
    const writes: Array<Record<string, unknown>> = [];
    const context = {
      agentId: 'agent-test',
      sessionId: 'session-test',
      sessionPath: '/tmp',
      toolUseDir: '/tmp',
      safeWrite: (payload: Record<string, unknown>) => {
        writes.push(payload);
      },
      logAssistantMessage: (content: string) => {
        messages.push(content);
      },
      appendAssistantOutput: (chunk: string) => {
        output.push(chunk);
      },
      getAssistantOutput: () => output.join(''),
      requestAbortDueToToolError: () => undefined,
      verboseLog: () => undefined,
      runtimeState: {},
    };

    adapter.handleInvocationStart({ prompt: 'hi' }, context);
    adapter.handleInvocationEvent({ type: 'text', data: 'hel' }, context);
    adapter.handleInvocationEvent({ type: 'text', data: 'lo' }, context);
    adapter.handleInvocationEvent({ type: 'end', stopReason: 'end_turn' }, context);

    expect(output.join('')).toBe('hello');
    expect(messages).toEqual(['hello']);
    expect(writes.some(write => write.type === 'message_added')).toBe(true);
  });
});
