import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { publishLocalSdkConfigForGeneration } from './local-sdk-generation-config';

test('generation publication preserves credentials and publishes stable HTTP across promotions', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-generation-publication-'));
  const previous = {
    directory: process.env.AGLIT_SDK_IPC_DIR,
    config: process.env.AGLIT_SDK_IPC_CONFIG_PATH,
    port: process.env.SERVER_PORT,
  };
  const configPath = path.join(dir, 'sdk-ipc.json');
  try {
    process.env.AGLIT_SDK_IPC_DIR = dir;
    process.env.AGLIT_SDK_IPC_CONFIG_PATH = configPath;
    process.env.SERVER_PORT = '59991'; // Candidate/runtime environment must not select routing.
    fs.writeFileSync(
      configPath,
      JSON.stringify({
        token: 'existing-credential',
        createdAt: 'original',
        httpBaseUrl: 'http://127.0.0.1:59991',
        clientMetadata: { owner: 'existing-client' },
      })
    );
    publishLocalSdkConfigForGeneration('candidate-a', '/Applications/Aglit AI.app', 55217);
    const first = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    assert.equal(first.token, 'existing-credential');
    assert.equal(first.createdAt, 'original');
    assert.equal(first.httpBaseUrl, 'http://127.0.0.1:55217');
    assert.deepEqual(first.clientMetadata, { owner: 'existing-client' });
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(configPath).mode & 0o777, 0o600);
    }
    assert.equal(
      JSON.parse(fs.readFileSync(path.join(dir, 'sdk-token.json'), 'utf8')).token,
      'existing-credential'
    );
    publishLocalSdkConfigForGeneration('candidate-b', '/Applications/Aglit AI.app', 55217);
    const second = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    assert.notEqual(second.endpoint, first.endpoint);
    assert.equal(second.httpBaseUrl, first.httpBaseUrl);
    assert.equal(second.token, first.token);
    assert.deepEqual(second.clientMetadata, first.clientMetadata);
    assert.throws(
      () => publishLocalSdkConfigForGeneration('candidate-c', '/Applications/Aglit AI.app', 0),
      /explicit stable/
    );
    assert.deepEqual(JSON.parse(fs.readFileSync(configPath, 'utf8')), second);
    const rename = fs.renameSync.bind(fs);
    const replacement = t.mock.method(fs, 'renameSync', (from, to) => {
      if (String(to) === configPath) {
        assert.deepEqual(JSON.parse(fs.readFileSync(configPath, 'utf8')), second);
        assert.equal(JSON.parse(fs.readFileSync(from, 'utf8')).httpBaseUrl,
          'http://127.0.0.1:55217');
        throw new Error('simulated publication failure');
      }
      return rename(from, to);
    });
    assert.throws(
      () => publishLocalSdkConfigForGeneration('candidate-d', '/Applications/Aglit AI.app', 55217),
      /simulated publication failure/
    );
    replacement.mock.restore();
    assert.deepEqual(JSON.parse(fs.readFileSync(configPath, 'utf8')), second);
    assert.deepEqual(fs.readdirSync(dir).sort(), ['sdk-ipc.json', 'sdk-token.json']);
  } finally {
    for (const [key, value] of [
      ['AGLIT_SDK_IPC_DIR', previous.directory],
      ['AGLIT_SDK_IPC_CONFIG_PATH', previous.config],
      ['SERVER_PORT', previous.port],
    ] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
