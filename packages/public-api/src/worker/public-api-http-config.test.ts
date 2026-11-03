import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { unpackPublicApiHttpConfig } from './public-api-http-config';

function declaredHttpConfig(name: string): Record<string, string> {
  const text = readFileSync(new URL(`../../${name}`, import.meta.url), 'utf8');
  const section = text.split(/^\[vars\.PUBLIC_API_HTTP_CONFIG\]\s*$/m)[1]?.split(/^\[/m)[0];
  assert.ok(section, 'Committed HTTP binding table is required');
  return Object.fromEntries(section.split('\n').filter(line => line.trim() && !line.trim().startsWith('#')).map(line => {
    const match = /^([A-Z0-9_]+)\s*=\s*("(?:[^"\\]|\\.)*")\s*$/.exec(line);
    assert.ok(match, 'HTTP binding table must contain explicit string settings');
    return [match[1], JSON.parse(match[2])];
  }));
}

test('committed production and development HTTP bindings unpack without configuration errors', () => {
  for (const name of ['wrangler.toml', 'wrangler.public-api.dev.toml']) {
    const config = declaredHttpConfig(name);
    assert.deepEqual(unpackPublicApiHttpConfig({ PUBLIC_API_HTTP_CONFIG: config }), { ...config, PUBLIC_API_HTTP_CONFIG: config });
    assert.equal(unpackPublicApiHttpConfig({ PUBLIC_API_HTTP_CONFIG: config, APPLE_CLIENT_ID: 'explicit' }).APPLE_CLIENT_ID, 'explicit');
  }
});

test('HTTP settings still reject credentials, unknown keys and non-string values', () => {
  for (const config of [{ STRIPE_SECRET_KEY: 'secret' }, { CLAIMED_ROLE: 'owner' }, { STRIPE_ENTERPRISE_PRICE_ID: 1 }]) {
    assert.throws(() => unpackPublicApiHttpConfig({ PUBLIC_API_HTTP_CONFIG: config }), /Invalid Public API HTTP configuration/);
  }
});
