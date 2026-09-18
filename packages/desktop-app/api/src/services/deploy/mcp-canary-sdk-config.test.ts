import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  assertMcpCanaryGeneration,
  assertMcpCanarySdkSupport,
  stopMcpCanaryChild,
  createMcpCanarySdkConfig,
} from './mcp-canary-sdk-config';

test('canary isolates the candidate endpoint without changing the active SDK config', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-canary-config-test-'));
  try {
    const source = path.join(dir, 'sdk-ipc.json');
    const previous = JSON.stringify({
      token: 'test-local-credential',
      httpBaseUrl: 'http://127.0.0.1:49118',
    });
    fs.writeFileSync(source, previous);
    const probe = createMcpCanarySdkConfig(source, 49217);
    const config = JSON.parse(fs.readFileSync(probe.configPath, 'utf8'));
    assert.equal(config.token, 'test-local-credential');
    assert.equal(config.httpBaseUrl, 'http://127.0.0.1:49217');
    assert.equal(config.httpFallbackDisabled, true);
    assert.equal(fs.readFileSync(source, 'utf8'), previous);
    if (process.platform !== 'win32')
      assert.equal(fs.statSync(probe.configPath).mode & 0o777, 0o600);
    probe.cleanup();
    probe.cleanup();
    assert.equal(fs.existsSync(path.dirname(probe.configPath)), false);
    assert.throws(() => createMcpCanarySdkConfig(source, 0));
    fs.writeFileSync(source, '{}');
    assert.throws(() => createMcpCanarySdkConfig(source, 49217), /credential/);
    assert.deepEqual(fs.readdirSync(dir), ['sdk-ipc.json']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('canary rejects old generation health for both candidate and stable routing', () => {
  assertMcpCanaryGeneration({ generationId: 'candidate' }, 'candidate');
  assertMcpCanaryGeneration({ activeGenerationId: 'candidate' }, 'candidate');
  assert.throws(() => assertMcpCanaryGeneration({ activeGenerationId: 'old' }, 'candidate'));
  assert.throws(() => assertMcpCanaryGeneration({ status: 'ok' }, 'candidate'));
});

test('capability gate checks the SDK embedded in the candidate executable without a separate package', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-canary-sdk-support-'));
  try {
    const entry = path.join(dir, 'mcp.js');
    fs.writeFileSync(
      entry,
      `if (!process.argv.includes('--sdk-capabilities')) process.exit(2); console.log(JSON.stringify({httpPinnedConfigVersion: 1}));`
    );
    assertMcpCanarySdkSupport(process.execPath, entry);
    fs.writeFileSync(entry, 'console.log(JSON.stringify({httpPinnedConfigVersion: 0}))');
    assert.throws(() => assertMcpCanarySdkSupport(process.execPath, entry), /does not support/);
    fs.writeFileSync(entry, "require('./missing-schema')");
    assert.throws(
      () => assertMcpCanarySdkSupport(process.execPath, entry),
      /could not load:.*Cannot find module/s
    );
    fs.writeFileSync(entry, "console.log('not a capability report')");
    assert.throws(() => assertMcpCanarySdkSupport(process.execPath, entry), /did not report/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('canary cleanup waits for its exact child to exit even when SIGTERM is ignored', async () => {
  const child = spawn(
    process.execPath,
    ['-e', "process.on('SIGTERM',()=>{});console.log('ready');setInterval(()=>{},1000)"],
    { stdio: ['pipe', 'pipe', 'pipe'] }
  );
  try {
    await new Promise<void>((resolve, reject) => {
      child.stdout.once('data', () => resolve());
      child.once('error', reject);
    });
    await stopMcpCanaryChild(child);
    assert.ok(child.exitCode !== null || child.signalCode !== null);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  }
});
