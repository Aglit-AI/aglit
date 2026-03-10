/// <reference types="jest" />

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ReadableStream as NodeReadableStream } from 'stream/web';
import {
  MessageChannel as NodeMessageChannel,
  MessagePort as NodeMessagePort,
} from 'worker_threads';

import { PathManager } from '../../../utils/path-manager';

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
const { GeminiAdapter } = require('./gemini-adapter') as { GeminiAdapter: new () => any };

const makeTempDir = (prefix: string): string => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

describe('GeminiAdapter auth selection safeguards', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('keeps oauth-personal selection when oauth artifacts are missing', () => {
    const adapter = new GeminiAdapter() as any;
    const configDir = makeTempDir('gemini-adapter-session-');
    const settingsPath = path.join(configDir, 'settings.json');
    fs.writeFileSync(
      settingsPath,
      JSON.stringify(
        {
          security: { auth: { selectedType: 'oauth-personal' } },
          general: { previewFeatures: true },
        },
        null,
        2
      )
    );

    adapter.enablePreviewFeatures(configDir);

    const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    expect(settings?.security?.auth?.selectedType).toBe('oauth-personal');

    fs.rmSync(configDir, { recursive: true, force: true });
  });

  it('keeps oauth-personal selection when oauth artifacts exist', () => {
    const adapter = new GeminiAdapter() as any;
    const configDir = makeTempDir('gemini-adapter-session-');
    const settingsPath = path.join(configDir, 'settings.json');
    fs.writeFileSync(path.join(configDir, 'oauth_creds.json'), '{"token":"ok"}');
    fs.writeFileSync(
      settingsPath,
      JSON.stringify(
        {
          security: { auth: { selectedType: 'oauth-personal' } },
        },
        null,
        2
      )
    );

    adapter.enablePreviewFeatures(configDir);

    const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    expect(settings?.security?.auth?.selectedType).toBe('oauth-personal');

    fs.rmSync(configDir, { recursive: true, force: true });
  });

  it('pins oauth-personal in host settings when oauth artifacts are missing', () => {
    const adapter = new GeminiAdapter();
    const hostConfigDir = makeTempDir('gemini-adapter-host-');
    const sessionPath = makeTempDir('gemini-adapter-runtime-session-');
    const hostSettingsPath = path.join(hostConfigDir, 'settings.json');
    fs.writeFileSync(
      hostSettingsPath,
      JSON.stringify(
        {
          security: { auth: { selectedType: 'oauth-personal' } },
        },
        null,
        2
      )
    );

    jest.spyOn(PathManager, 'getGeminiConfigDir').mockReturnValue(hostConfigDir);
    jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(sessionPath);

    adapter.buildEnvironment({
      sessionPath,
      sessionId: 'test-session',
      agentId: 'root-agent',
      workingDirectory: sessionPath,
      terminalProfileSummary: '',
    });

    const settings = JSON.parse(fs.readFileSync(hostSettingsPath, 'utf8'));
    expect(settings?.security?.auth?.selectedType).toBe('oauth-personal');

    fs.rmSync(sessionPath, { recursive: true, force: true });
    fs.rmSync(hostConfigDir, { recursive: true, force: true });
  });

  it('sets oauth-personal in host settings when oauth artifacts exist', () => {
    const adapter = new GeminiAdapter();
    const hostConfigDir = makeTempDir('gemini-adapter-host-');
    const sessionPath = makeTempDir('gemini-adapter-runtime-session-');
    const hostSettingsPath = path.join(hostConfigDir, 'settings.json');
    fs.writeFileSync(path.join(hostConfigDir, 'oauth_creds.json'), '{"token":"ok"}');
    fs.writeFileSync(hostSettingsPath, JSON.stringify({}, null, 2));

    jest.spyOn(PathManager, 'getGeminiConfigDir').mockReturnValue(hostConfigDir);
    jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(sessionPath);

    adapter.buildEnvironment({
      sessionPath,
      sessionId: 'test-session',
      agentId: 'root-agent',
      workingDirectory: sessionPath,
      terminalProfileSummary: '',
    });

    const settings = JSON.parse(fs.readFileSync(hostSettingsPath, 'utf8'));
    expect(settings?.security?.auth?.selectedType).toBe('oauth-personal');

    fs.rmSync(sessionPath, { recursive: true, force: true });
    fs.rmSync(hostConfigDir, { recursive: true, force: true });
  });
});

describe('GeminiAdapter account verification recovery', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  const createInvocationContext = (writeToProcess?: jest.Mock) =>
    ({
      agentId: 'root-agent',
      sessionId: 'session-verify',
      sessionPath: '/tmp/session-verify',
      toolUseDir: '/tmp/session-verify/tool-use',
      conversationLogPath: '/tmp/session-verify/conversation.log',
      safeWrite: jest.fn(),
      logAssistantMessage: jest.fn(),
      appendAssistantOutput: jest.fn(),
      getAssistantOutput: () => '',
      requestAbortDueToToolError: jest.fn(),
      writeToProcess,
      verboseLog: jest.fn(),
      runtimeState: {},
    }) as any;

  it('sends Enter when Gemini outputs the account verification menu', () => {
    const adapter = new GeminiAdapter() as any;
    const writeToProcess = jest.fn();
    const context = createInvocationContext(writeToProcess);

    adapter.handleStdoutChunk(
      {
        raw: `Further action is required to use this service.\n● 1. Verify your account\n  2. Change authentication\nLearn more: https://support.google.com/accounts?p=al_alert\n`,
        stripped:
          'Further action is required to use this service. Verify your account Change authentication',
      },
      context
    );

    expect(writeToProcess).toHaveBeenCalledTimes(1);
    expect(writeToProcess).toHaveBeenCalledWith('\n');
  });

  it('only sends Enter once per invocation even if prompt repeats', () => {
    const adapter = new GeminiAdapter() as any;
    const writeToProcess = jest.fn();
    const context = createInvocationContext(writeToProcess);
    const verificationChunk = {
      raw: `Further action is required to use this service.\n● 1. Verify your account\n  2. Change authentication\n`,
      stripped: 'Further action is required to use this service. Verify your account',
    };

    adapter.handleStderrChunk(verificationChunk, context);
    adapter.handleStdoutChunk(verificationChunk, context);

    expect(writeToProcess).toHaveBeenCalledTimes(1);
    expect(writeToProcess).toHaveBeenCalledWith('\n');
  });
});

describe('GeminiAdapter no-tool hardening', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('disables read_file core tool when AGLIT_GEMINI_DISABLE_TOOLS=1', () => {
    const adapter = new GeminiAdapter() as any;
    const configDir = makeTempDir('gemini-adapter-disable-tools-');
    const sessionPath = makeTempDir('gemini-adapter-disable-tools-session-');

    adapter.ensureMcpServerRegistration(configDir, 'aglit-test', {
      agentId: 'agent-test',
      sessionId: 'session-test',
      sessionPath,
      mcpStandalonePath: '/tmp/mcp-stdio-server.js',
      appPath: '/tmp/aglit-app',
      hostHomeDir: configDir,
      env: {
        AGLIT_GEMINI_DISABLE_TOOLS: '1',
      },
    });

    const settingsPath = path.join(configDir, 'settings.json');
    const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    expect(settings?.tools?.core ?? []).toEqual([]);
    expect(Array.isArray(settings?.tools?.disabled)).toBe(true);
    expect(settings.tools.disabled).toContain('read_file');

    fs.rmSync(sessionPath, { recursive: true, force: true });
    fs.rmSync(configDir, { recursive: true, force: true });
  });
});

describe('GeminiAdapter image prompt delivery', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('sends image-backed prompts via stdin instead of argv', () => {
    const adapter = new GeminiAdapter();
    const userDataPath = makeTempDir('gemini-adapter-userdata-');
    const sessionPath = path.join(userDataPath, 'agents', 'root-agent', 'sessions', 'session-test');
    const attachmentsDir = path.join(sessionPath, 'attachments');
    const imagePath = path.join(attachmentsDir, 'photo.jpg');

    fs.mkdirSync(attachmentsDir, { recursive: true });
    fs.writeFileSync(imagePath, 'image-bytes');

    jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(userDataPath);

    const sanitized = adapter.sanitizeArgs(['--model', 'gemini-3-flash-preview'], 'Make it noir');
    const attached = adapter.attachImage(imagePath, 'image/jpeg', sanitized);
    const stdinContent = adapter.buildStdinContent(attached.imageAttachment!);

    expect(attached.cliArgs.some(arg => arg.includes('Image: @'))).toBe(false);
    expect(attached.imageAttachment).toEqual(
      expect.objectContaining({
        mimeType: 'image/jpeg',
      })
    );
    expect(attached.imageAttachment?.prompt).toContain('Make it noir');
    expect(attached.imageAttachment?.prompt).toContain(`Image: @${attached.imageAttachment?.path}`);
    expect(stdinContent).toBe(attached.imageAttachment?.prompt);

    fs.rmSync(userDataPath, { recursive: true, force: true });
  });
});
