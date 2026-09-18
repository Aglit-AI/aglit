import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  GROK_PROXY_MODEL_IDS,
  isGrokProxyPostPath,
  isGrokRequestedModel,
  listGrokAuthEntries,
  loadConfigFromEnv,
  resolveConfiguredGrokHomes,
  resolveGrokUpstreamUrl,
  rewriteGrokProxyPath,
  selectPreferredGrokAuthEntry,
  shouldRotateGrokHomeOnUpstreamStatus,
} from '../src/server.ts';

test('rotates Grok homes on auth, quota, and gateway failures', () => {
  assert.equal(shouldRotateGrokHomeOnUpstreamStatus(429), true);
  assert.equal(shouldRotateGrokHomeOnUpstreamStatus(401), true);
  assert.equal(shouldRotateGrokHomeOnUpstreamStatus(403), true);
  assert.equal(shouldRotateGrokHomeOnUpstreamStatus(502), true);
  assert.equal(shouldRotateGrokHomeOnUpstreamStatus(503), true);
  assert.equal(shouldRotateGrokHomeOnUpstreamStatus(504), true);
  assert.equal(shouldRotateGrokHomeOnUpstreamStatus(400), false);
  assert.equal(shouldRotateGrokHomeOnUpstreamStatus(422), false);
  assert.equal(shouldRotateGrokHomeOnUpstreamStatus(200), false);
});

test('prefers xAI API OAuth over grok.com consumer tokens', () => {
  const selected = selectPreferredGrokAuthEntry(
    listGrokAuthEntries({
      'https://grok.com': { key: 'grok-com-oidc', refresh_token: 'grok-refresh' },
      'https://auth.x.ai::user': { key: 'xai-live-key', email: 'grok@example.com' },
    })
  );
  assert.equal(selected?.issuer, 'https://auth.x.ai::user');
  assert.equal(selected?.record.key, 'xai-live-key');
});

test('identifies Grok model ids', () => {
  assert.equal(isGrokRequestedModel('grok-4.6'), true);
  assert.equal(isGrokRequestedModel('GROK-4.5'), true);
  assert.equal(isGrokRequestedModel('gpt-5.6'), false);
  assert.equal(isGrokRequestedModel(null), false);
});

test('joins Grok upstream URLs under /v1 instead of replacing it', () => {
  assert.equal(
    resolveGrokUpstreamUrl('/v1/responses', '', 'https://api.x.ai/v1'),
    'https://api.x.ai/v1/responses'
  );
  assert.equal(
    resolveGrokUpstreamUrl('/backend-api/codex/responses', '?stream=true', 'https://api.x.ai/v1'),
    'https://api.x.ai/v1/responses?stream=true'
  );
  assert.equal(
    resolveGrokUpstreamUrl('/v1/chat/completions', '', 'https://api.x.ai/v1/'),
    'https://api.x.ai/v1/chat/completions'
  );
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
