import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { copyManagedDeviceRegistry, copyModelProxyRuntime } from './deployment-bundle.mjs';
import { buildGlmSidecarPlist } from './provision-glm-sidecar.mjs';

test('release includes canonical device public identities without unrelated registration data', t => {
  const root = mkdtempSync(join(tmpdir(), 'aglit-model-registry-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, 'registry.json');
  const destination = join(root, 'managed-device-registry.json');
  writeFileSync(
    source,
    JSON.stringify([
      {
        deviceId: 'registered-device',
        deviceIdentity: { publicKey: 'canonical-public-key' },
        bootstrapSecret: 'must-not-ship',
      },
    ])
  );
  copyManagedDeviceRegistry(source, destination);
  assert.deepEqual(JSON.parse(readFileSync(destination, 'utf8')), [
    { deviceId: 'registered-device', deviceIdentity: { publicKey: 'canonical-public-key' } },
  ]);
  writeFileSync(source, JSON.stringify([{ deviceId: 'incomplete-device' }]));
  assert.throws(() => copyManagedDeviceRegistry(source, destination), /incomplete/);
});

test('release contains sibling modules and rejects an incomplete build before copying', t => {
  const root = mkdtempSync(join(tmpdir(), 'aglit-model-bundle-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, 'source');
  const destination = join(root, 'release', 'src');
  mkdirSync(source);
  writeFileSync(join(source, 'server.js'), "import './glm-fallback.js';");
  assert.throws(() => copyModelProxyRuntime(source, destination), /glm-fallback.js/);
  writeFileSync(join(source, 'glm-fallback.js'), 'export const ready = true;');
  copyModelProxyRuntime(source, destination);
  assert.equal(
    readFileSync(join(destination, 'glm-fallback.js'), 'utf8'),
    'export const ready = true;'
  );
});

test('sidecar launch configuration uses credential files and escapes XML paths', () => {
  const plist = buildGlmSidecarPlist({
    label: 'ai.aglit.model-proxy-test.glm',
    node: '/runtime/node',
    launcher: '/release/scripts/tools/codex-cloudflare-glm.mjs',
    python: '/runtime/venv/bin/python',
    tokenFile: '/private/AI & tools/token',
    keyFile: '/private/sidecar-key',
    account: '8ccd8a0c0c37fbe50594937c55680004',
    port: 4011,
    logDir: '/logs',
  });
  assert.match(plist, /CLOUDFLARE_GLM_TOKEN_FILE/);
  assert.match(plist, /MODEL_PROXY_GLM_FALLBACK_API_KEY_FILE/);
  assert.match(plist, /AI &amp; tools/);
  assert.doesNotMatch(plist, /<key>CLOUDFLARE_GLM_TOKEN<\/key>/);
  assert.doesNotMatch(plist, /<key>MODEL_PROXY_GLM_FALLBACK_API_KEY<\/key>/);
});
