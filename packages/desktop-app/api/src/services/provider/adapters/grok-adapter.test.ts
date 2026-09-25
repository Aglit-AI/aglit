/// <reference types="jest" />

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { PathManager } from '../../../utils/path-manager';
import {
  applyGrokAglitProxyProcessEnv,
  extractExhaustedGrokGatewayFailureFromUnifiedLog,
  extractGrokGatewayFailure,
  extractGrokGatewayFailureFromUnifiedLog,
  extractGrokNativeSessionIdFromEvent,
  extractLatestGrokSessionId,
  parseGrokApiErrorStatus,
  parseGrokUnifiedInferenceRetry,
  GrokAdapter,
} from './grok-adapter';

const makeTempDir = (prefix: string): string => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

const makeJwt = (expSeconds: number): string => {
  const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ exp: expSeconds })).toString('base64url');
  return `${header}.${payload}.sig`;
};

describe('GrokAdapter', () => {
  const originalGrokCliPath = process.env.AGLIT_GROK_CLI_PATH;
  const originalFetch = globalThis.fetch;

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
    globalThis.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({ error: 'invalid_grant' }),
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    jest.restoreAllMocks();
    globalThis.fetch = originalFetch;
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
    expect(sanitized.cliArgs).not.toContain('--system-prompt-override');
  });

  it('writes Grok session AGENTS.md and overrides the system prompt off -p', () => {
    const sessionPath = makeTempDir('grok-agents-home-');
    const adapter = new GrokAdapter();
    const runtimePrompt = 'Use Aglit MCP tools. Never quote runtime instructions in speak.';
    const sanitized = adapter.sanitizeArgs([], 'List available tools', {
      grokSessionPath: sessionPath,
      developerInstructions: runtimePrompt,
    });
    const grokHome = path.join(sessionPath, '.grok-home');
    const agentsPath = path.join(grokHome, 'AGENTS.md');
    const rulesPath = path.join(grokHome, 'rules', 'aglit-runtime.md');
    expect(fs.readFileSync(agentsPath, 'utf8')).toContain('Use Aglit MCP tools.');
    expect(fs.readFileSync(rulesPath, 'utf8')).toContain('Use Aglit MCP tools.');
    expect(sanitized.cliArgs).toContain('--system-prompt-override');
    expect(sanitized.cliArgs).toContain(runtimePrompt);
    expect(sanitized.cliArgs).toContain('--rules');
    expect(sanitized.cliArgs).toContain(rulesPath);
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

  it('points Grok at the Aglit public model proxy when a public token is present', () => {
    const adapter = new GrokAdapter();
    const config = adapter.buildConfig({
      agentId: 'root-agent',
      sessionId: 'session-1',
      commandPath: '/tmp/mcp-stdio-server.js',
      projectPath: '/tmp/project',
      env: {
        AGLIT_PUBLIC_API_ACCESS_TOKEN: 'token',
        AGLIT_PUBLIC_MODEL_PROXY_BASE_URL: 'https://console.aglit.ai/api/models/v1',
        GROK_MODEL: 'grok-4.6',
      },
    }) as string;

    expect(config).toContain('[endpoints]');
    expect(config).toContain('models_base_url = "https://console.aglit.ai/api/models/v1"');
    expect(config).toContain('[model."grok-4.6"]');
    expect(config).toContain('api_backend = "responses"');
    expect(config).toContain('env_key = ["XAI_API_KEY", "AGLIT_PUBLIC_API_ACCESS_TOKEN"]');
  });

  it('aliases the public model proxy token onto Grok CLI auth', () => {
    const env = applyGrokAglitProxyProcessEnv({
      AGLIT_PUBLIC_API_ACCESS_TOKEN: 'token',
      AGLIT_PUBLIC_MODEL_PROXY_BASE_URL: 'https://console.aglit.ai/api/models/v1',
    });

    expect(env.XAI_API_KEY).toBe('token');
    expect(env.GROK_CODE_XAI_API_KEY).toBe('token');
    expect(env.GROK_MODELS_BASE_URL).toBe('https://console.aglit.ai/api/models/v1');
  });

  it('keeps Grok HOME inside session GROK_HOME so host grok.com OIDC cannot override the proxy', () => {
    const env = applyGrokAglitProxyProcessEnv({
      AGLIT_PUBLIC_API_ACCESS_TOKEN: 'token',
      AGLIT_PUBLIC_MODEL_PROXY_BASE_URL: 'https://console.aglit.ai/api/models/v1',
      GROK_HOME: '/tmp/session/.grok-home',
      HOME: '/Users/host',
    });

    expect(env.HOME).toBe('/tmp/session/.grok-home');
    expect(env.ORIG_HOME).toBe('/Users/host');
    expect(env.XAI_API_KEY).toBe('token');
  });

  it('points Grok at the device-signed local model proxy', () => {
    const env = applyGrokAglitProxyProcessEnv({
      AGLIT_LOCAL_MODEL_PROXY_BASE_URL: 'http://127.0.0.1:49281/backend-api/codex',
    });

    expect(env.XAI_API_KEY).toBe('local-signed-proxy');
    expect(env.GROK_CODE_XAI_API_KEY).toBe('local-signed-proxy');
    expect(env.GROK_MODELS_BASE_URL).toBe('http://127.0.0.1:49281/v1');
  });

  it('writes Aglit proxy endpoints for the device-signed local proxy', () => {
    const adapter = new GrokAdapter();
    const config = adapter.buildConfig({
      agentId: 'root-agent',
      sessionId: 'session-1',
      commandPath: '/tmp/mcp-stdio-server.js',
      projectPath: '/tmp/project',
      env: {
        AGLIT_LOCAL_MODEL_PROXY_BASE_URL: 'http://127.0.0.1:49281/backend-api/codex',
        GROK_MODEL: 'grok-4.6',
      },
    }) as string;

    expect(config).toContain('[endpoints]');
    expect(config).toContain('models_base_url = "http://127.0.0.1:49281/v1"');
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

  it('seeds auth.json into the session GROK_HOME', async () => {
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
      await adapter.prepareSession('agent-test', 'session-test', sessionPath, sessionPath);
      const seeded = path.join(sessionPath, '.grok-home', 'auth.json');
      expect(fs.existsSync(seeded)).toBe(true);
    } finally {
      if (!hadHostAuth && fs.existsSync(hostAuthPath)) {
        fs.rmSync(hostAuthPath, { force: true });
      }
      fs.rmSync(sessionPath, { recursive: true, force: true });
    }
  });

  it('still seeds grok.com auth when only the local dummy proxy token is present', async () => {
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
      await adapter.prepareSession('agent-test', 'session-test', sessionPath, sessionPath, {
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

  it('does not seed grok.com OIDC when the public model proxy is configured', async () => {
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
    const sessionAuth = path.join(sessionPath, '.grok-home', 'auth.json');
    fs.mkdirSync(path.dirname(sessionAuth), { recursive: true, mode: 0o700 });
    fs.writeFileSync(sessionAuth, '{"stale":true}', 'utf8');

    try {
      await adapter.prepareSession('agent-test', 'session-test', sessionPath, sessionPath, {
        env: { AGLIT_PUBLIC_API_ACCESS_TOKEN: 'token' },
      });
      expect(fs.existsSync(sessionAuth)).toBe(false);
    } finally {
      if (previousHostAuth == null) {
        fs.rmSync(hostAuthPath, { force: true });
      } else {
        fs.writeFileSync(hostAuthPath, previousHostAuth, 'utf8');
      }
      fs.rmSync(sessionPath, { recursive: true, force: true });
    }
  });

  it('prefers unexpired host grok.com auth over expired app grok-home auth', async () => {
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
      await adapter.prepareSession('agent-test', 'session-test', sessionPath, sessionPath);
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

  it('treats JWT-expired grok.com auth as expired even when expires_at is in the future', async () => {
    const adapter = new GrokAdapter();
    const sessionPath = makeTempDir('grok-adapter-jwt-expired-');
    const appGrokHome = path.join(os.tmpdir(), 'aglit-grok-home');
    const hostAuthPath = path.join(os.homedir(), '.grok', 'auth.json');
    const hadHostAuth = fs.existsSync(hostAuthPath);
    const previousHostAuth = hadHostAuth ? fs.readFileSync(hostAuthPath, 'utf8') : null;
    fs.mkdirSync(appGrokHome, { recursive: true, mode: 0o700 });
    fs.writeFileSync(
      path.join(appGrokHome, 'auth.json'),
      JSON.stringify({
        'https://auth.x.ai::stale': {
          email: 'stale@example.com',
          key: makeJwt(Math.floor(Date.now() / 1000) - 3600),
          expires_at: '2099-01-01T00:00:00.000Z',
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
          key: makeJwt(Math.floor(Date.now() / 1000) + 3600),
          expires_at: '2099-01-01T00:00:00.000Z',
        },
      }),
      'utf8'
    );

    try {
      await adapter.prepareSession('agent-test', 'session-test', sessionPath, sessionPath);
      const seeded = JSON.parse(
        fs.readFileSync(path.join(sessionPath, '.grok-home', 'auth.json'), 'utf8')
      );
      expect(seeded).toEqual(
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

  it('refreshes expired grok.com OAuth before seeding session GROK_HOME', async () => {
    const adapter = new GrokAdapter();
    const sessionPath = makeTempDir('grok-adapter-refresh-');
    const appGrokHome = path.join(os.tmpdir(), 'aglit-grok-home');
    const hostAuthPath = path.join(os.homedir(), '.grok', 'auth.json');
    const hadHostAuth = fs.existsSync(hostAuthPath);
    const previousHostAuth = hadHostAuth ? fs.readFileSync(hostAuthPath, 'utf8') : null;
    const refreshedAccess = makeJwt(Math.floor(Date.now() / 1000) + 3600);
    (globalThis.fetch as unknown as jest.Mock).mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        access_token: refreshedAccess,
        refresh_token: 'rotated-refresh',
        expires_in: 3600,
      }),
    });
    fs.mkdirSync(appGrokHome, { recursive: true, mode: 0o700 });
    fs.writeFileSync(
      path.join(appGrokHome, 'auth.json'),
      JSON.stringify({
        'https://auth.x.ai::expired': {
          email: 'expired@example.com',
          key: makeJwt(Math.floor(Date.now() / 1000) - 3600),
          refresh_token: 'old-refresh',
          oidc_client_id: 'b1a00492-073a-47ea-816f-4c329264a828',
          expires_at: '2020-01-01T00:00:00.000Z',
        },
      }),
      'utf8'
    );
    if (hadHostAuth) {
      fs.rmSync(hostAuthPath, { force: true });
    }

    try {
      await adapter.prepareSession('agent-test', 'session-test', sessionPath, sessionPath);
      const seeded = JSON.parse(
        fs.readFileSync(path.join(sessionPath, '.grok-home', 'auth.json'), 'utf8')
      );
      expect(seeded['https://auth.x.ai::expired']).toEqual(
        expect.objectContaining({
          key: refreshedAccess,
          refresh_token: 'rotated-refresh',
        })
      );
      expect(globalThis.fetch).toHaveBeenCalledWith(
        'https://auth.x.ai/oauth2/token',
        expect.objectContaining({ method: 'POST' })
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
    expect(writes.filter(write => write.type === 'text_delta').map(write => write.delta)).toEqual([
      'hel',
      'lo',
    ]);
    adapter.handleProcessExit(context);
    const added = writes.find(write => write.type === 'message_added') as
      | { message?: Record<string, unknown> }
      | undefined;
    expect(added?.message).toEqual(
      expect.objectContaining({
        content: 'hello',
        role: 'assistant',
      })
    );
    expect(added?.message?.messageType).not.toBe('thought');
    expect(added?.message?.isReasoning).not.toBe(true);
  });

  it('extracts Grok 502 retry text as a gateway failure', () => {
    expect(
      parseGrokApiErrorStatus(
        'API error (status 502 Bad Gateway): Grok is temporarily unavailable. Please try again in a moment. (HTTP 502).'
      )
    ).toBe(502);
    expect(
      extractGrokGatewayFailure(
        'API error (status 502 Bad Gateway): Grok is temporarily unavailable. Please try again in a moment. (HTTP 502).'
      )
    ).toContain('502');
    expect(extractGrokGatewayFailure('ordinary log line')).toBeNull();
    expect(
      extractGrokGatewayFailure(
        JSON.stringify({
          type: 'tool_call_update',
          content: 'previous turn mentioned HTTP 502 and Aglit could not complete the request',
        })
      )
    ).toBeNull();
  });

  it('extracts Grok 502 retries from grok-home unified.jsonl lines', () => {
    const line = JSON.stringify({
      ts: '2026-09-04T21:37:25.593Z',
      msg: 'shell.turn.inference_retry',
      ctx: {
        attempt: 1,
        max_retries: 15,
        kind: 'api',
        reason:
          'API error (status 502 Bad Gateway): Grok is temporarily unavailable. Please try again in a moment. (HTTP 502).',
      },
    });
    expect(extractGrokGatewayFailureFromUnifiedLog(line)).toContain('502');
    expect(extractExhaustedGrokGatewayFailureFromUnifiedLog(line)).toBeNull();
    expect(parseGrokUnifiedInferenceRetry(line)).toMatchObject({
      attempt: 1,
      maxRetries: 15,
      retriesExhausted: false,
    });
    expect(
      extractExhaustedGrokGatewayFailureFromUnifiedLog(
        JSON.stringify({
          msg: 'shell.turn.inference_retry',
          ctx: {
            attempt: 15,
            max_retries: 15,
            kind: 'api',
            reason:
              'API error (status 502 Bad Gateway): Grok is temporarily unavailable. Please try again in a moment. (HTTP 502).',
          },
        })
      )
    ).toContain('502');
    expect(
      extractGrokGatewayFailureFromUnifiedLog(
        JSON.stringify({ msg: 'shell.turn.inference_start', ctx: { loop_index: 1 } })
      )
    ).toBeNull();
    expect(
      extractGrokGatewayFailureFromUnifiedLog(
        JSON.stringify({
          msg: 'prompt.dump',
          message:
            'API error (status 502 Bad Gateway): Grok is temporarily unavailable. Please try again in a moment. (HTTP 502).',
        })
      )
    ).toBeNull();
  });

  it('lets Grok retry in-process 502s and only aborts after retries are exhausted', async () => {
    const sessionPath = makeTempDir('grok-unified-502-');
    const logPath = path.join(sessionPath, '.grok-home', 'logs', 'unified.jsonl');
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    fs.writeFileSync(logPath, '', 'utf8');

    const adapter = new GrokAdapter();
    const writes: Array<Record<string, unknown>> = [];
    const aborts: string[] = [];
    const context = {
      agentId: 'agent-test',
      sessionId: 'session-unified-502',
      sessionPath,
      toolUseDir: sessionPath,
      safeWrite: (payload: Record<string, unknown>) => {
        writes.push(payload);
      },
      logAssistantMessage: () => undefined,
      appendAssistantOutput: () => undefined,
      getAssistantOutput: () => '',
      requestAbortDueToToolError: (toolName?: string) => {
        aborts.push(toolName ?? '');
      },
      verboseLog: () => undefined,
      runtimeState: {},
    };

    adapter.handleInvocationStart({ prompt: 'continue' }, context);
    fs.appendFileSync(
      logPath,
      `${JSON.stringify({
        msg: 'shell.turn.inference_retry',
        ctx: {
          attempt: 1,
          max_retries: 15,
          kind: 'api',
          reason:
            'API error (status 502 Bad Gateway): Grok is temporarily unavailable. Please try again in a moment. (HTTP 502).',
        },
      })}\n`
    );

    await new Promise(resolve => setTimeout(resolve, 400));
    expect(aborts).toEqual([]);
    expect(writes.some(write => write.type === 'provider_error')).toBe(false);

    fs.appendFileSync(
      logPath,
      `${JSON.stringify({
        msg: 'shell.turn.inference_retry',
        ctx: {
          attempt: 15,
          max_retries: 15,
          kind: 'api',
          reason:
            'API error (status 502 Bad Gateway): Grok is temporarily unavailable. Please try again in a moment. (HTTP 502).',
        },
      })}\n`
    );
    await new Promise(resolve => setTimeout(resolve, 400));
    expect(aborts).toEqual(['grok_gateway']);
    expect(writes.some(write => write.type === 'provider_error')).toBe(true);
    adapter.handleProcessExit(context);
    fs.rmSync(sessionPath, { recursive: true, force: true });
  });

  it('does not abort a live Grok turn on the first gateway 502; reports it if the process exits empty', () => {
    const adapter = new GrokAdapter();
    const writes: Array<Record<string, unknown>> = [];
    const aborts: string[] = [];
    const context = {
      agentId: 'agent-test',
      sessionId: 'session-502',
      sessionPath: '/tmp',
      toolUseDir: '/tmp',
      safeWrite: (payload: Record<string, unknown>) => {
        writes.push(payload);
      },
      logAssistantMessage: () => undefined,
      appendAssistantOutput: () => undefined,
      getAssistantOutput: () => '',
      requestAbortDueToToolError: (toolName?: string) => {
        aborts.push(toolName ?? '');
      },
      verboseLog: () => undefined,
      runtimeState: {},
    };

    adapter.handleInvocationStart({ prompt: 'continue' }, context);
    adapter.handleStderrChunk(
      {
        raw: 'API error (status 502 Bad Gateway): Grok is temporarily unavailable. (HTTP 502).\n',
        stripped:
          'API error (status 502 Bad Gateway): Grok is temporarily unavailable. (HTTP 502).\n',
      },
      context
    );

    expect(writes.some(write => write.type === 'provider_error')).toBe(false);
    expect(aborts).toEqual([]);

    context.exitSignal = 'SIGTERM';
    const exitResult = adapter.handleProcessExit(context);
    expect(exitResult?.providerEvent?.type).toBe('provider_error');
    expect(exitResult?.providerEvent?.message).toContain('502');
    expect((exitResult?.providerEvent?.details as { status?: number })?.status).toBe(502);
  });

  it('does not abort a live Grok turn when tool stdout quotes an earlier 502', () => {
    const adapter = new GrokAdapter();
    const writes: Array<Record<string, unknown>> = [];
    const aborts: string[] = [];
    const context = {
      agentId: 'agent-test',
      sessionId: 'session-quoted-502',
      sessionPath: '/tmp',
      toolUseDir: '/tmp',
      safeWrite: (payload: Record<string, unknown>) => {
        writes.push(payload);
      },
      logAssistantMessage: () => undefined,
      appendAssistantOutput: () => undefined,
      getAssistantOutput: () => '',
      requestAbortDueToToolError: (toolName?: string) => {
        aborts.push(toolName ?? '');
      },
      verboseLog: () => undefined,
      runtimeState: {},
    };

    adapter.handleInvocationStart({ prompt: 'continue' }, context);
    adapter.handleStdoutChunk(
      {
        raw: '',
        stripped: `${JSON.stringify({
          type: 'tool_call_update',
          toolCallId: 'call-quoted-502',
          content: [
            {
              type: 'content',
              content: {
                type: 'text',
                text: 'API error (status 502 Bad Gateway): Grok is temporarily unavailable. (HTTP 502).',
              },
            },
          ],
        })}\n`,
      },
      context
    );

    expect(aborts).toEqual([]);
    expect(writes.some(write => write.type === 'provider_error')).toBe(false);
  });

  it('treats a silent Grok exit as a provider error so routing can fail over', () => {
    const adapter = new GrokAdapter();
    const context = {
      agentId: 'agent-test',
      sessionId: 'session-silent',
      sessionPath: '/tmp',
      toolUseDir: '/tmp',
      safeWrite: () => undefined,
      logAssistantMessage: () => undefined,
      appendAssistantOutput: () => undefined,
      getAssistantOutput: () => '',
      requestAbortDueToToolError: () => undefined,
      verboseLog: () => undefined,
      runtimeState: {},
    };

    adapter.handleInvocationStart({ prompt: 'hello' }, context);
    expect(adapter.handleProcessExit(context)?.providerEvent?.message).toBe(
      'Grok exited without a response.'
    );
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
    adapter.handleProcessExit(context);
  });
});
