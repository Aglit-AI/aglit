/// <reference types="jest" />

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { PathManager } from '../../../utils/path-manager';
import {
  applyGrokAglitProxyProcessEnv,
  extractGrokNativeSessionIdFromEvent,
  extractLatestGrokSessionId,
  GrokAdapter,
} from './grok-adapter';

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
    expect(sanitized.interactivePreferred).toBe(false);
    expect(sanitized.cliArgs).toContain('--output-format');
    expect(sanitized.cliArgs).toContain('streaming-json');
    expect(sanitized.cliArgs).toContain('--always-approve');
    expect(sanitized.cliArgs).toContain('--permission-mode');
    expect(sanitized.cliArgs).toContain('bypassPermissions');
    expect(sanitized.cliArgs).toContain('--disallowed-tools');
    const disallowedIndex = sanitized.cliArgs.indexOf('--disallowed-tools');
    expect(disallowedIndex).toBeGreaterThanOrEqual(0);
    const disallowedTools = sanitized.cliArgs[disallowedIndex + 1] ?? '';
    expect(disallowedTools).toContain('run_terminal_cmd');
    expect(disallowedTools).toContain('run_terminal_command');
    expect(disallowedTools.split(',')).not.toContain('read_file');
    expect(disallowedTools.split(',')).not.toContain('image_gen');
    expect(disallowedTools.split(',')).not.toContain('image_edit');
    expect(sanitized.cliArgs).toContain('-p');
    expect(sanitized.cliArgs.at(-1)).toBe('List available tools');
  });

  it('tells Grok to inspect images with native read_file and use Imagine tools', () => {
    const adapter = new GrokAdapter();
    const withFileTool = adapter.getProviderToolGuardrail({
      agentConfig: { toolIds: ['p1_file'] } as any,
    });

    expect(withFileTool).toContain('VISION:');
    expect(withFileTool).toContain('native `read_file`');
    expect(withFileTool).toContain('p1_file` action="view"');
    expect(withFileTool).toContain('NATIVE IMAGE GENERATION:');
    expect(withFileTool).toContain('image_gen');
    expect(withFileTool).toContain('image_edit');
  });

  it('resumes an existing Grok CLI session with -r like Codex exec resume', () => {
    const adapter = new GrokAdapter();
    const sanitized = adapter.sanitizeArgs([], 'Continue the same work', {
      grokResumeSessionId: '01a06919-9369-77f1-9304-5165b5a1de67',
    });
    const resumeIndex = sanitized.cliArgs.indexOf('-r');
    expect(resumeIndex).toBeGreaterThanOrEqual(0);
    expect(sanitized.cliArgs[resumeIndex + 1]).toBe('01a06919-9369-77f1-9304-5165b5a1de67');
    expect(sanitized.cliArgs.indexOf('-p')).toBeGreaterThan(resumeIndex);
    expect(sanitized.cliArgs.at(-1)).toBe('Continue the same work');
  });

  it('reads the latest Grok native session id from GROK_HOME', () => {
    const sessionPath = makeTempDir('grok-native-sessions-');
    const cwdDir = path.join(
      sessionPath,
      '.grok-home',
      'sessions',
      encodeURIComponent('/Users/admin/Projects/aglit-ai')
    );
    const older = path.join(cwdDir, '01a06919-9369-77f1-9304-5165b5a1de67');
    const newer = path.join(cwdDir, '01a06933-63bc-7733-98f7-3d099b19f483');
    fs.mkdirSync(older, { recursive: true });
    fs.mkdirSync(newer, { recursive: true });
    const olderTime = new Date('2026-09-03T21:08:00.000Z');
    const newerTime = new Date('2026-09-03T21:36:00.000Z');
    fs.utimesSync(older, olderTime, olderTime);
    fs.utimesSync(newer, newerTime, newerTime);
    try {
      expect(extractLatestGrokSessionId(sessionPath)).toBe('01a06933-63bc-7733-98f7-3d099b19f483');
      expect(
        extractGrokNativeSessionIdFromEvent({
          type: 'turn_started',
          session_id: '01a06919-9369-77f1-9304-5165b5a1de67',
        })
      ).toBe('01a06919-9369-77f1-9304-5165b5a1de67');
    } finally {
      fs.rmSync(sessionPath, { recursive: true, force: true });
    }
  });

  it('strips NUL bytes from the resume prompt so Node spawn can start', () => {
    const adapter = new GrokAdapter();
    const sanitized = adapter.sanitizeArgs([], 'Follow up\0 from a binary rg hit');
    expect(sanitized.cliArgs.at(-1)).toBe('Follow up from a binary rg hit');
    expect(sanitized.cliArgs.at(-1)?.includes('\0')).toBe(false);
  });

  it('omits --model grok-4.6 so a session with an empty CLI catalog can still start', () => {
    const adapter = new GrokAdapter();
    const sanitized = adapter.sanitizeArgs(['--model', 'grok-4.6'], 'hi');
    expect(sanitized.cliArgs).not.toContain('--model');
    expect(sanitized.cliArgs).not.toContain('grok-4.6');
  });

  it('keeps explicit non-default Grok model flags', () => {
    const adapter = new GrokAdapter();
    const sanitized = adapter.sanitizeArgs(['--model', 'grok-4.5'], 'hi');
    expect(sanitized.cliArgs).toContain('--model');
    expect(sanitized.cliArgs).toContain('grok-4.5');
  });

  it('attaches images as ACP prompt-json content blocks instead of a path hint', () => {
    const adapter = new GrokAdapter();
    const sessionPath = makeTempDir('grok-adapter-image-');
    const imagePath = path.join(sessionPath, 'pixel.png');
    fs.writeFileSync(
      imagePath,
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
        'base64'
      )
    );

    try {
      const sanitized = adapter.sanitizeArgs([], 'What digits are in this image?');
      const attached = adapter.attachImage(imagePath, 'image/png', sanitized);

      expect(attached.cliArgs).not.toContain('-p');
      expect(attached.cliArgs).toContain('--prompt-json');
      const jsonIndex = attached.cliArgs.indexOf('--prompt-json');
      const blocks = JSON.parse(attached.cliArgs[jsonIndex + 1] ?? '[]') as Array<
        Record<string, unknown>
      >;
      expect(blocks).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            type: 'image',
            mimeType: 'image/png',
            data: expect.any(String),
          }),
          expect.objectContaining({
            type: 'text',
            text: 'What digits are in this image?',
          }),
        ])
      );
      expect(String(blocks.find(block => block.type === 'image')?.data ?? '')).toHaveLength(
        fs.readFileSync(imagePath).toString('base64').length
      );
    } finally {
      fs.rmSync(sessionPath, { recursive: true, force: true });
    }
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
    expect(config).toContain('expose_image_base64 = true');
    expect(config).toContain('"--use-desktop-approvals"');
    expect(config).toContain('--agent-id');
    expect(config).toContain('aglit-lucas-agent');
    expect(config).toContain('--session-id');
    expect(config).toContain('chat-test-session');
    expect(config).toContain('[cli]');
    expect(config).toContain('auto_update = false');
    expect(config).toContain('[features]');
    expect(config).toContain('image_gen = true');
    expect(config).not.toContain('[model.');
  });

  it('does not point Grok at the Aglit Codex model proxy when a public token is present', () => {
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

    expect(config).not.toContain('[endpoints]');
    expect(config).not.toContain('models_base_url');
    expect(config).not.toContain('[model.');
    expect(config).not.toContain('api_backend = "responses"');
  });

  it('does not alias the public Codex proxy token onto Grok CLI auth', () => {
    const env = applyGrokAglitProxyProcessEnv({
      AGLIT_PUBLIC_API_ACCESS_TOKEN: 'token',
      AGLIT_PUBLIC_MODEL_PROXY_BASE_URL: 'https://app.aglit.ai/api/models/v1',
    });

    expect(env.XAI_API_KEY).toBeUndefined();
    expect(env.GROK_CODE_XAI_API_KEY).toBeUndefined();
    expect(env.GROK_MODELS_BASE_URL).toBeUndefined();
  });

  it('does not point Grok at the local Codex dummy proxy', () => {
    const env = applyGrokAglitProxyProcessEnv({
      AGLIT_PROXY_DUMMY_TOKEN: 'local-signed-proxy',
      AGLIT_LOCAL_MODEL_PROXY_BASE_URL: 'http://127.0.0.1:55280/v1',
    });

    expect(env.XAI_API_KEY).toBeUndefined();
    expect(env.GROK_CODE_XAI_API_KEY).toBeUndefined();
    expect(env.GROK_MODELS_BASE_URL).toBeUndefined();
  });

  it('does not write Aglit proxy endpoints for the local dummy token', () => {
    const adapter = new GrokAdapter();
    const config = adapter.buildConfig({
      agentId: 'root-agent',
      sessionId: 'session-1',
      commandPath: '/tmp/mcp-stdio-server.js',
      projectPath: '/tmp/project',
      env: {
        AGLIT_PROXY_DUMMY_TOKEN: 'local-signed-proxy',
        AGLIT_LOCAL_MODEL_PROXY_BASE_URL: 'http://127.0.0.1:55280/v1',
        GROK_MODEL: 'grok-4.6',
      },
    }) as string;

    expect(config).not.toContain('[endpoints]');
    expect(config).not.toContain('[model.');
    expect(config).not.toContain('models_base_url');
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

  it('still seeds grok.com auth when only the local dummy proxy token is present', () => {
    const adapter = new GrokAdapter();
    const sessionPath = makeTempDir('grok-adapter-dummy-');
    const hostAuthPath = path.join(os.homedir(), '.grok', 'auth.json');
    const hadHostAuth = fs.existsSync(hostAuthPath);
    const appGrokHome = path.join(os.tmpdir(), 'aglit-grok-home');
    const appModelsCache = path.join(appGrokHome, 'models_cache.json');
    fs.mkdirSync(appGrokHome, { recursive: true, mode: 0o700 });
    fs.writeFileSync(appModelsCache, '{"models":{"grok-4.6":{}}}', 'utf8');

    if (!hadHostAuth) {
      fs.mkdirSync(path.dirname(hostAuthPath), { recursive: true, mode: 0o700 });
      fs.writeFileSync(hostAuthPath, '{"test":true}', 'utf8');
    }

    try {
      adapter.prepareSession('agent-test', 'session-test', sessionPath, sessionPath, {
        env: { AGLIT_PROXY_DUMMY_TOKEN: 'local-signed-proxy' },
      });
      const seeded = path.join(sessionPath, '.grok-home', 'auth.json');
      expect(fs.existsSync(seeded)).toBe(true);
      expect(fs.existsSync(path.join(sessionPath, '.grok-home', 'models_cache.json'))).toBe(true);
    } finally {
      if (!hadHostAuth && fs.existsSync(hostAuthPath)) {
        fs.rmSync(hostAuthPath, { force: true });
      }
      fs.rmSync(sessionPath, { recursive: true, force: true });
      fs.rmSync(appModelsCache, { force: true });
    }
  });

  it('still seeds grok.com auth when a public Codex proxy token is present', () => {
    const adapter = new GrokAdapter();
    const sessionPath = makeTempDir('grok-adapter-proxy-');
    const hostAuthPath = path.join(os.homedir(), '.grok', 'auth.json');
    const hadHostAuth = fs.existsSync(hostAuthPath);
    const previousHostAuth = hadHostAuth ? fs.readFileSync(hostAuthPath, 'utf8') : null;
    fs.mkdirSync(path.dirname(hostAuthPath), { recursive: true, mode: 0o700 });
    fs.writeFileSync(
      hostAuthPath,
      JSON.stringify({
        'https://auth.x.ai::test': {
          email: 'host@example.com',
          expires_at: '2099-01-01T00:00:00.000Z',
        },
      }),
      'utf8'
    );

    try {
      adapter.prepareSession('agent-test', 'session-test', sessionPath, sessionPath, {
        env: { AGLIT_PUBLIC_API_ACCESS_TOKEN: 'token' },
      });
      const sessionAuth = path.join(sessionPath, '.grok-home', 'auth.json');
      expect(fs.existsSync(sessionAuth)).toBe(true);
      expect(JSON.parse(fs.readFileSync(sessionAuth, 'utf8'))).toEqual(
        expect.objectContaining({
          'https://auth.x.ai::test': expect.objectContaining({ email: 'host@example.com' }),
        })
      );
    } finally {
      if (previousHostAuth == null) {
        fs.rmSync(hostAuthPath, { force: true });
      } else {
        fs.writeFileSync(hostAuthPath, previousHostAuth, 'utf8');
      }
      fs.rmSync(sessionPath, { recursive: true, force: true });
    }
  });

  it('prefers unexpired host grok.com auth over expired app grok-home auth', () => {
    const adapter = new GrokAdapter();
    const sessionPath = makeTempDir('grok-adapter-unexpired-');
    const appGrokHome = path.join(os.tmpdir(), 'aglit-grok-home');
    const hostAuthPath = path.join(os.homedir(), '.grok', 'auth.json');
    const hadHostAuth = fs.existsSync(hostAuthPath);
    const previousHostAuth = hadHostAuth ? fs.readFileSync(hostAuthPath, 'utf8') : null;
    fs.mkdirSync(appGrokHome, { recursive: true, mode: 0o700 });
    fs.writeFileSync(
      path.join(appGrokHome, 'auth.json'),
      JSON.stringify({
        'https://auth.x.ai::expired': {
          email: 'expired@example.com',
          expires_at: '2020-01-01T00:00:00.000Z',
        },
      }),
      'utf8'
    );
    fs.mkdirSync(path.dirname(hostAuthPath), { recursive: true, mode: 0o700 });
    fs.writeFileSync(
      hostAuthPath,
      JSON.stringify({
        'https://auth.x.ai::fresh': {
          email: 'fresh@example.com',
          expires_at: '2099-01-01T00:00:00.000Z',
        },
      }),
      'utf8'
    );

    try {
      adapter.prepareSession('agent-test', 'session-test', sessionPath, sessionPath);
      const seeded = JSON.parse(
        fs.readFileSync(path.join(sessionPath, '.grok-home', 'auth.json'), 'utf8')
      );
      expect(seeded).toEqual(
        expect.objectContaining({
          'https://auth.x.ai::fresh': expect.objectContaining({ email: 'fresh@example.com' }),
        })
      );
      const refreshedAppAuth = JSON.parse(
        fs.readFileSync(path.join(appGrokHome, 'auth.json'), 'utf8')
      );
      expect(refreshedAppAuth).toEqual(
        expect.objectContaining({
          'https://auth.x.ai::fresh': expect.objectContaining({ email: 'fresh@example.com' }),
        })
      );
    } finally {
      if (previousHostAuth == null) {
        fs.rmSync(hostAuthPath, { force: true });
      } else {
        fs.writeFileSync(hostAuthPath, previousHostAuth, 'utf8');
      }
      fs.rmSync(sessionPath, { recursive: true, force: true });
      fs.rmSync(path.join(appGrokHome, 'auth.json'), { force: true });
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
    expect(writes.some(write => write.type === 'provider_invocation_started')).toBe(true);
    expect(writes.some(write => write.type === 'message_added')).toBe(true);
  });

  it('persists thought cards before tools so follow-ups keep a dedicated thought card', () => {
    const adapter = new GrokAdapter();
    const output: string[] = [];
    const messages: Array<{ content: string; metadata?: Record<string, unknown> }> = [];
    const writes: Array<Record<string, unknown>> = [];
    const context = {
      agentId: 'agent-test',
      sessionId: 'session-thoughts',
      sessionPath: '/tmp',
      toolUseDir: '/tmp',
      safeWrite: (payload: Record<string, unknown>) => {
        writes.push(payload);
      },
      logAssistantMessage: (content: string, options?: { metadata?: Record<string, unknown> }) => {
        messages.push({ content, metadata: options?.metadata });
      },
      appendAssistantOutput: (chunk: string) => {
        output.push(chunk);
      },
      getAssistantOutput: () => output.join(''),
      requestAbortDueToToolError: () => undefined,
      verboseLog: () => undefined,
      runtimeState: {},
    };

    adapter.handleInvocationStart({ prompt: 'finish the todo' }, context);
    adapter.handleInvocationEvent(
      {
        method: 'session/update',
        params: {
          update: {
            sessionUpdate: 'agent_thought_chunk',
            content: { text: 'I will mark the remaining todo done.' },
          },
        },
      },
      context
    );
    adapter.handleInvocationEvent(
      {
        method: 'session/update',
        params: {
          update: {
            sessionUpdate: 'tool_call',
            title: 'p1_system',
            toolCallId: 'call-1',
          },
        },
      },
      context
    );

    expect(messages).toEqual([
      {
        content: 'I will mark the remaining todo done.',
        metadata: { messageType: 'thought', isReasoning: true, provider: 'grok' },
      },
    ]);
    const thoughtWrite = writes.find(write => write.type === 'message_added') as
      | { message?: Record<string, unknown> }
      | undefined;
    expect(thoughtWrite?.message).toEqual(
      expect.objectContaining({
        content: 'I will mark the remaining todo done.',
        isReasoning: true,
        messageType: 'thought',
      })
    );
  });
});
