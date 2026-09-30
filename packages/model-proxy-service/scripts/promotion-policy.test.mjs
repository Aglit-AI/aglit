import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

import { expectedDisableFastPriority, promotionSmokeBody } from './promotion-policy.mjs';

const source = readFileSync(new URL('./deploy-mike.mjs', import.meta.url), 'utf8');
const start = source.indexOf("if (args.includes('--promote-existing')) {");
const end = source.indexOf('\nif (!newInstanceOnly', start);
// Execute the actual promotion branch with transport/signing isolated: no deployment or inference.
const branch = source.slice(start, end);

async function promote(options = {}) {
  const health = {
    ok: true,
    trustedWorkerPublicKeyFingerprint: 'fingerprint',
    codexDisableFastPriorityServiceTier: options.disable ?? false,
    codexForceReasoningEffort: null,
    codexHomePoolSize: 2,
    ...options.candidate,
  };
  const calls = [],
    writes = [],
    bodies = [];
  const before = { ingress: [{ hostname: 'models.test', service: 'http://old' }] };
  let config = structuredClone(before);
  const env = {
    CLOUDFLARE_ACCOUNT_ID: 'account',
    MODEL_PROXY_CLOUDFLARE_TUNNEL_ID: 'tunnel',
    CLOUDFLARE_API_TOKEN: 'test-token',
    AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY: 'a2V5',
    MODEL_PROXY_PUBLIC_HOSTNAME: 'models.test',
    MODEL_PROXY_EXPECTED_CODEX_HOME_POOL_SIZE: '2',
    ...options.env,
  };
  const fetch = async (url, init = {}) => {
    calls.push(url);
    if (url.includes('api.cloudflare.com')) {
      if (init.method === 'PUT') {
        config = JSON.parse(init.body).config;
        writes.push(structuredClone(config));
      }
      return { ok: true, json: async () => ({ success: true, result: { config } }) };
    }
    if (url.endsWith('/health')) {
      return {
        ok: true,
        json: async () => (url.startsWith('https:') ? { ...health, ...options.public } : health),
      };
    }
    if (init.body === '{}') return { status: options.unsignedStatus ?? 403 };
    bodies.push(JSON.parse(init.body));
    const failed =
      options.signedFailure || (options.publicSignedFailure && url.startsWith('https:'));
    return {
      ok: !failed,
      status: failed ? 503 : 200,
      body: (async function* () {
        yield Buffer.from(
          'data: {"type":"response.output_text.delta","delta":"OK"}\n' +
            'data: {"type":"response.completed","response":{"status":"completed"}}\n'
        );
      })(),
    };
  };
  const context = vm.createContext({
    args: ['--promote-existing'],
    flagValue: name => options.flags?.[name] ?? null,
    disableFastPriorityServiceTier: options.policy ?? null,
    expectedDisableFastPriority,
    promotionSmokeBody,
    process: { env, exit() {} },
    Buffer,
    structuredClone,
    fetch,
    AbortSignal,
    Date,
    host: 'candidate.test',
    httpPort: 49280,
    randomUUID: () => 'nonce',
    createPrivateKey: () => ({}),
    createPublicKey: () => ({ export: () => Buffer.from('key') }),
    createHash: () => ({
      update() {
        return this;
      },
      digest: () => 'fingerprint',
    }),
    sign: () => Buffer.from('signature'),
    constants: { RSA_PKCS1_PADDING: 1 },
    console: { log() {} },
    setTimeout: callback => {
      callback();
    },
  });
  let error;
  try {
    await vm.runInContext('(async () => {' + branch + '})()', context);
  } catch (caught) {
    error = caught;
  }
  return { error, calls, writes, bodies, before };
}

test('policy defaults to fast and accepts explicit emergency boolean aliases', () => {
  for (const value of [null, undefined, '0', 'false', ' no '])
    assert.equal(expectedDisableFastPriority(value), false);
  for (const value of ['1', 'TRUE', 'yes']) assert.equal(expectedDisableFastPriority(value), true);
  for (const value of ['', 'typo', 'on']) assert.throws(() => expectedDisableFastPriority(value));
});

test('actual promotion accepts default fast and explicit emergency disable', async () => {
  for (const options of [{}, { policy: '1', disable: true }]) {
    const result = await promote(options);
    assert.equal(result.error, undefined);
    assert.equal(result.writes.length, 1);
    assert.equal(result.bodies.length, 2);
    assert.equal(result.bodies[0].model, 'gpt-6.1-sol');
    assert.equal(result.bodies[0].reasoning.effort, 'medium');
  }
});

test('candidate mismatches and missing/nonboolean policy never change routing', async () => {
  for (const candidate of [
    { codexDisableFastPriorityServiceTier: true },
    { codexDisableFastPriorityServiceTier: undefined },
    { codexDisableFastPriorityServiceTier: 'false' },
    { trustedWorkerPublicKeyFingerprint: 'other' },
    { codexHomePoolSize: 1 },
    { codexForceReasoningEffort: 'high' },
    { ok: false },
  ]) {
    const result = await promote({ candidate });
    assert.ok(result.error);
    assert.equal(result.writes.length, 0);
  }
  const emergency = await promote({ policy: 'true', disable: false });
  assert.ok(emergency.error);
  assert.equal(emergency.writes.length, 0);
});

test('public policy/auth/pool/reasoning drift rolls routing back', async () => {
  for (const publicHealth of [
    { codexDisableFastPriorityServiceTier: true },
    { codexDisableFastPriorityServiceTier: undefined },
    { codexDisableFastPriorityServiceTier: 'false' },
    { trustedWorkerPublicKeyFingerprint: 'other' },
    { codexHomePoolSize: 1 },
    { codexForceReasoningEffort: 'high' },
  ]) {
    const result = await promote({ public: publicHealth });
    assert.ok(result.error);
    assert.equal(result.writes.length, 2);
    assert.deepEqual(result.writes[1], result.before);
  }
});

test('unsigned acceptance and failed signed smoke prevent promotion', async () => {
  for (const options of [{ unsignedStatus: 200 }, { signedFailure: true }]) {
    const result = await promote(options);
    assert.ok(result.error);
    assert.equal(result.writes.length, 0);
  }
});

test('public signed smoke failure and emergency-policy drift restore old routing', async () => {
  for (const options of [
    { publicSignedFailure: true },
    { policy: '1', disable: true, public: { codexDisableFastPriorityServiceTier: false } },
  ]) {
    const result = await promote(options);
    assert.ok(result.error);
    assert.equal(result.writes.length, 2);
    assert.deepEqual(result.writes[1], result.before);
  }
});

test('explicit smoke model/reasoning survive both signed requests', async () => {
  const result = await promote({
    flags: { '--smoke-model': 'gpt-6-astra', '--smoke-reasoning-effort': 'high' },
  });
  assert.equal(result.error, undefined);
  for (const body of result.bodies) {
    assert.equal(body.model, 'gpt-6-astra');
    assert.equal(body.reasoning.effort, 'high');
  }
  assert.throws(() => promotionSmokeBody('', 'medium'));
  assert.throws(() => promotionSmokeBody('gpt-6.1-sol', 'invalid'));
});
