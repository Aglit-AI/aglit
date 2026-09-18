/// <reference types="jest" />

import 'reflect-metadata';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import {
  buildHermesConfigYaml,
  generateHermesMcpServerName,
  HERMES_DISABLED_NATIVE_TOOLSETS,
  HermesAdapter,
  resolveHermesInferenceEndpoint,
} from './hermes-adapter';

describe('HermesAdapter', () => {
  it('uses app.aglit.ai as the public models URL and the device-signed local hop when present', () => {
    const endpoint = resolveHermesInferenceEndpoint({
      AGLIT_LOCAL_MODEL_PROXY_BASE_URL: 'http://127.0.0.1:49281/backend-api/codex',
      AGLIT_PROXY_DUMMY_TOKEN: 'local-signed-proxy',
      AGLIT_PUBLIC_MODEL_PROXY_BASE_URL: 'https://app.aglit.ai/api/models/v1',
    });
    expect(endpoint).toEqual({
      publicUrl: 'https://app.aglit.ai/api/models/v1',
      requestUrl: 'http://127.0.0.1:49281/v1',
      token: 'local-signed-proxy',
      usesDeviceSigning: true,
    });
  });

  it('falls back to app.aglit.ai with the public token when no local signer is present', () => {
    const endpoint = resolveHermesInferenceEndpoint({
      AGLIT_PUBLIC_API_ACCESS_TOKEN: 'public-token',
    });
    expect(endpoint?.publicUrl).toBe('https://app.aglit.ai/api/models/v1');
    expect(endpoint?.requestUrl).toBe('https://app.aglit.ai/api/models/v1');
    expect(endpoint?.usesDeviceSigning).toBe(false);
  });

  it('writes MCP-only config with no tool timeouts', () => {
    const yaml = buildHermesConfigYaml({
      agentId: 'aglit-mike-agent',
      sessionId: 'session-1',
      model: 'gpt-6-astra',
      endpoint: {
        publicUrl: 'https://app.aglit.ai/api/models/v1',
        requestUrl: 'http://127.0.0.1:49281/v1',
        token: 'local-signed-proxy',
        usesDeviceSigning: true,
      },
      mcpCommand: '/usr/bin/node',
      mcpArgs: ['mcp-stdio-server.js', '--agent-id', 'aglit-mike-agent'],
      mcpEnv: { AGLIT_SDK_TRANSPORT: 'http' },
    });
    expect(yaml).toContain('https://app.aglit.ai/api/models/v1');
    expect(yaml).toContain('http://127.0.0.1:49281/v1');
    expect(yaml).toContain('timeout: 2147483');
    expect(yaml).toContain('elicitation:');
    expect(yaml).not.toMatch(/\n {4}timeout: (30|120|300)\n/);
    expect(yaml).toContain('approvals:\n  mode: off');
    expect(yaml).toContain(`- mcp-${generateHermesMcpServerName('aglit-mike-agent')}`);
    for (const toolset of HERMES_DISABLED_NATIVE_TOOLSETS) {
      expect(yaml).toContain(`- ${toolset}`);
    }
  });

  it('uses Hermes native chat transport for explicit Chat Completions routes', () => {
    const yaml = buildHermesConfigYaml({
      agentId: 'aglit-agle-agent',
      sessionId: 'chat-native',
      model: 'glm-5.3-flash-cloudflare',
      inferenceFormat: 'chat_completions',
      endpoint: {
        publicUrl: 'https://app.aglit.ai/api/models/v1',
        requestUrl: 'http://127.0.0.1:49281/v1',
        token: 'signed-proxy',
        usesDeviceSigning: true,
      },
      mcpCommand: '/usr/bin/node',
      mcpArgs: [],
      mcpEnv: {},
      fallbackRoutes: [{ model: 'gpt-5.6-sol', format: 'responses' }],
    });
    expect(yaml).toContain('transport: openai_chat');
    expect(yaml).toContain('transport: codex_responses');
    expect(yaml).toContain('discover_models: false');
  });

  it('sanitizes to a one-shot stream-json invocation with yolo and no native tools', () => {
    const adapter = new HermesAdapter();
    const sanitized = adapter.sanitizeArgs([], 'Use p1_system speak to say hello');
    expect(sanitized.cliArgs).toEqual(
      expect.arrayContaining([
        'chat',
        '--oneshot',
        '--format',
        'stream-json',
        '--yolo',
        '--ignore-rules',
        '-q',
        'Use p1_system speak to say hello',
      ])
    );
    expect(sanitized.cliArgs.join(' ')).not.toContain('--safe-mode');
    expect(sanitized.cliArgs).not.toContain('--provider');
  });

  it('writes session config under .hermes-home', () => {
    const sessionPath = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-adapter-'));
    const adapter = new HermesAdapter();
    adapter.writeConfigToHost({
      agentId: 'aglit-agle-agent',
      sessionId: 'sess-1',
      sessionPath,
      mcpStandalonePath: '/tmp/mcp-stdio-server.js',
      appPath: '/tmp/app',
      hostHomeDir: os.homedir(),
      env: {
        AGLIT_LOCAL_MODEL_PROXY_BASE_URL: 'http://127.0.0.1:49281/backend-api/codex',
        AGLIT_PROXY_DUMMY_TOKEN: 'local-signed-proxy',
        AGLIT_MODEL: 'gpt-6-astra',
      },
      developerInstructions: 'Use Aglit MCP tools only.',
    });
    const home = path.join(sessionPath, '.hermes-home');
    const config = fs.readFileSync(path.join(home, 'config.yaml'), 'utf8');
    const dotenv = fs.readFileSync(path.join(home, '.env'), 'utf8');
    expect(config).toContain('https://app.aglit.ai/api/models/v1');
    expect(config).toContain('--use-desktop-approvals');
    expect(config).toMatch(/--compressed-tools[\s\S]*?true/);
    expect(config).toContain('timeout: 2147483');
    expect(dotenv).toContain(
      'AGLIT_PUBLIC_MODEL_PROXY_BASE_URL=https://app.aglit.ai/api/models/v1'
    );
    expect(fs.readFileSync(path.join(home, 'AGENTS.md'), 'utf8')).toContain(
      'Use Aglit MCP tools only.'
    );
    fs.rmSync(sessionPath, { recursive: true, force: true });
  });
});
