import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  GROK_PROXY_MODEL_IDS,
  isGrokProxyPostPath,
  isGrokRequestedModel,
  loadConfigFromEnv,
  resolveConfiguredGrokHomes,
  rewriteGrokProxyPath,
} from '../src/server.ts';

test('identifies Grok model ids', () => {
  assert.equal(isGrokRequestedModel('grok-4.6'), true);
  assert.equal(isGrokRequestedModel('GROK-4.5'), true);
  assert.equal(isGrokRequestedModel('gpt-5.6'), false);
  assert.equal(isGrokRequestedModel(null), false);
});

test('rewrites Codex native grok paths onto the xAI v1 API', () => {
  assert.equal(rewriteGrokProxyPath('/backend-api/codex/chat/completions'), '/chat/completions');
  assert.equal(rewriteGrokProxyPath('/backend-api/codex/responses'), '/responses');
  assert.equal(rewriteGrokProxyPath('/v1/chat/completions'), '/chat/completions');
  assert.equal(rewriteGrokProxyPath('/v1/responses'), '/responses');
  assert.equal(isGrokProxyPostPath('/backend-api/codex/chat/completions'), true);
  assert.equal(isGrokProxyPostPath('/backend-api/codex/models'), false);
});

test('loads Grok homes from env', () => {
  const grokHome = mkdtempSync(join(tmpdir(), 'grok-home-'));
  mkdirSync(grokHome, { recursive: true });
  writeFileSync(
    join(grokHome, 'auth.json'),
    JSON.stringify({
      'https://auth.x.ai::test': {
        key: 'xai-test',
        email: 'grok@example.com',
      },
    })
  );

  const config = loadConfigFromEnv({
    HOME: tmpdir(),
    MODEL_PROXY_BACKEND: 'codex',
    MODEL_PROXY_GROK_HOME: grokHome,
    MODEL_PROXY_GROK_HOMES: grokHome,
  } as NodeJS.ProcessEnv);

  assert.equal(config.grokHome, grokHome);
  assert.deepEqual(resolveConfiguredGrokHomes(config), [grokHome]);
  assert.ok(GROK_PROXY_MODEL_IDS.includes('grok-4.6'));
});
