import 'reflect-metadata';

import type { AglitRouteTarget, ProviderModelSettings } from '@aglit-ai/types';

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ReadableStream as NodeReadableStream } from 'stream/web';
import {
  MessageChannel as NodeMessageChannel,
  MessagePort as NodeMessagePort,
} from 'worker_threads';

let mockHomeDir: string | null = null;

jest.mock('os', () => {
  const actual = jest.requireActual('os');
  return {
    ...actual,
    homedir: jest.fn(() => mockHomeDir ?? actual.homedir()),
  };
});

jest.mock('./adapters/provider-read-tool-mirror', () => ({
  mirrorProviderReadTool: jest.fn(),
}));

import { PathManager } from '../../utils/path-manager';
import { resolveAglitProviderCandidates } from './aglit-routing';
import { CodexAdapter } from './adapters/codex-adapter';
import { CopilotAdapter } from './adapters/copilot-adapter';

if (!(globalThis as any).ReadableStream) {
  (globalThis as any).ReadableStream = NodeReadableStream;
}
if (!(globalThis as any).MessagePort) {
  (globalThis as any).MessagePort = NodeMessagePort;
}
if (!(globalThis as any).MessageChannel) {
  (globalThis as any).MessageChannel = NodeMessageChannel;
}

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { GeminiAdapter } = require('./adapters/gemini-adapter') as {
  GeminiAdapter: new () => any;
};

const resolveSingleAglitCandidate = (provider: AglitRouteTarget) => {
  const candidates = resolveAglitProviderCandidates({
    providerSettings: {
      aglitRouteTargets: [provider],
    } as ProviderModelSettings,
    availableProviders: new Set([provider]),
  });

  expect(candidates).toHaveLength(1);
  expect(candidates[0]?.provider).toBe(provider);
  expect(typeof candidates[0]?.model).toBe('string');
  return candidates[0]!;
};

describe('Aglit routed credential seeding', () => {
  let tempRoot = '';

  beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-credential-seeding-'));
  });

  afterEach(() => {
    mockHomeDir = null;
    jest.restoreAllMocks();
    if (tempRoot) {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('routes to Codex and seeds the session Codex home from existing legacy auth', () => {
    resolveSingleAglitCandidate('codex');

    const tempHome = path.join(tempRoot, 'home');
    const legacyCodexDir = path.join(tempHome, '.codex');
    const appCodexDir = path.join(tempRoot, 'userData', '.codex');
    const appXdgCodexDir = path.join(tempRoot, 'userData', '.config', 'codex');
    const sessionPath = path.join(tempRoot, 'session');
    const workingDirectory = path.join(tempRoot, 'workspace');

    fs.mkdirSync(legacyCodexDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(appCodexDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(appXdgCodexDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(workingDirectory, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(legacyCodexDir, 'auth.json'), '{"source":"legacy-codex"}', 'utf8');

    mockHomeDir = tempHome;
    jest.spyOn(PathManager, 'getCodexConfigDir').mockReturnValue(appCodexDir);
    jest.spyOn(PathManager, 'getCodexXdgConfigDir').mockReturnValue(appXdgCodexDir);

    const adapter = new CodexAdapter();
    adapter.prepareSession('agent-test', 'session-test', sessionPath, workingDirectory);

    const sessionAuthPath = path.join(workingDirectory, '.codex-home', '.codex', 'auth.json');
    expect(fs.existsSync(sessionAuthPath)).toBe(true);
    expect(JSON.parse(fs.readFileSync(sessionAuthPath, 'utf8'))).toEqual({
      source: 'legacy-codex',
    });
  });

  it('routes to Gemini and copies oauth credentials into the session Gemini home', () => {
    resolveSingleAglitCandidate('gemini');

    const hostHomeDir = path.join(tempRoot, 'home');
    const hostConfigDir = path.join(tempRoot, 'userData', '.gemini');
    const sessionPath = path.join(tempRoot, 'session');
    fs.mkdirSync(hostConfigDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(sessionPath, { recursive: true, mode: 0o700 });
    fs.writeFileSync(
      path.join(hostConfigDir, 'oauth_creds.json'),
      '{"token":"gemini-oauth"}',
      'utf8'
    );
    fs.writeFileSync(
      path.join(hostConfigDir, 'settings.json'),
      JSON.stringify({ security: { auth: { selectedType: 'oauth-personal' } } }, null, 2),
      'utf8'
    );

    jest.spyOn(PathManager, 'getGeminiConfigDir').mockReturnValue(hostConfigDir);
    jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(path.join(tempRoot, 'userData'));

    const adapter = new GeminiAdapter();
    const env = adapter.buildEnvironment({
      sessionPath,
      sessionId: 'session-test',
      agentId: 'agent-test',
      workingDirectory: sessionPath,
      terminalProfileSummary: '',
    });

    adapter.writeConfigToHost({
      agentId: 'agent-test',
      sessionId: 'session-test',
      sessionPath,
      mcpStandalonePath: path.join(tempRoot, 'mcp-stdio-server.js'),
      appPath: tempRoot,
      hostHomeDir,
      env,
    });

    const sessionOauthPath = path.join(sessionPath, '.gemini-home', '.gemini', 'oauth_creds.json');
    expect(fs.existsSync(sessionOauthPath)).toBe(true);
    expect(JSON.parse(fs.readFileSync(sessionOauthPath, 'utf8'))).toEqual({
      token: 'gemini-oauth',
    });
  });

  it('routes to Copilot and seeds the app-managed Copilot config from existing legacy auth', () => {
    resolveSingleAglitCandidate('copilot');

    const tempHome = path.join(tempRoot, 'home');
    const legacyCopilotDir = path.join(tempHome, '.config', 'github-copilot');
    const appCopilotDir = path.join(tempRoot, 'userData', '.copilot');
    const sessionPath = path.join(tempRoot, 'session');
    const workingDirectory = path.join(tempRoot, 'workspace');

    fs.mkdirSync(legacyCopilotDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(sessionPath, { recursive: true, mode: 0o700 });
    fs.mkdirSync(workingDirectory, { recursive: true, mode: 0o700 });
    fs.writeFileSync(
      path.join(legacyCopilotDir, 'hosts.json'),
      '{"github.com":{"oauth_token":"copilot-token"}}',
      'utf8'
    );

    mockHomeDir = tempHome;
    jest.spyOn(PathManager, 'getCopilotConfigDir').mockReturnValue(appCopilotDir);

    const adapter = new CopilotAdapter();
    adapter.prepareSession('agent-test', 'session-test', sessionPath, workingDirectory);

    const seededHostsPath = path.join(appCopilotDir, 'hosts.json');
    expect(fs.existsSync(seededHostsPath)).toBe(true);
    expect(JSON.parse(fs.readFileSync(seededHostsPath, 'utf8'))).toEqual({
      'github.com': { oauth_token: 'copilot-token' },
    });
  });
});
