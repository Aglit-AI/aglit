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

  it('clears stale oauth-personal selection when oauth artifacts are missing', () => {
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
    expect(settings?.security?.auth?.selectedType).toBeUndefined();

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

  it('does not force oauth-personal in host settings when oauth artifacts are missing', () => {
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
    expect(settings?.security?.auth?.selectedType).toBeUndefined();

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
