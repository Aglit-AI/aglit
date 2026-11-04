const assert = require('node:assert/strict');
const { test } = require('node:test');
const { getEventListeners } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const esbuild = require('esbuild');

test('native Copilot device grant preserves owner custody and bounded cancellation', async t => {
  const directory = fs.mkdtempSync(path.join(process.env.AGLIT_TEST_OUTPUT_ROOT ?? os.tmpdir(), 'copilot-oauth-'));
  const output = path.join(directory, 'oauth.cjs');
  esbuild.buildSync({ entryPoints: [path.join(__dirname, 'native-copilot-oauth.ts')],
    bundle: true, platform: 'node', format: 'cjs', outfile: output, logLevel: 'silent' });
  const { beginNativeCopilotDeviceLogin, parseCopilotOAuthCredential, COPILOT_DEVICE_CLIENT_ID } = require(output);
  const original = { fetch: global.fetch, setTimeout: global.setTimeout, now: Date.now };
  let now = 1000000, delays;
  Date.now = () => now;
  global.setTimeout = (fn, ms, ...args) => {
    delays.push(ms);
    return original.setTimeout(fn, ms < 100000 ? 1 : ms, ...args);
  };
  t.after(() => {
    global.fetch = original.fetch; global.setTimeout = original.setTimeout; Date.now = original.now;
    fs.rmSync(directory, { recursive: true, force: true });
  });

  async function fixture(options = {}) {
    now = 1000000; delays = [];
    const signal = new AbortController();
    let allowed = true, persisted, originalBuffer, polls = 0, identityReads = 0;
    const errors = [...(options.errors ?? [])];
    global.fetch = async (url, request) => {
      if (url.endsWith('/device/code')) {
        assert.deepEqual(JSON.parse(request.body), { client_id: COPILOT_DEVICE_CLIENT_ID, scope: 'read:user' });
        return Response.json({ device_code: 'device-fixture', user_code: 'ABCD-EF12',
          verification_uri: 'https://github.com/login/device', expires_in: 900, interval: 1 });
      }
      if (url.endsWith('/access_token')) {
        polls++;
        const error = errors.shift();
        if (error === 'network') throw TypeError('fetch failed');
        if (error === 'rate-limit') return new Response('', { status: 429, headers: { 'retry-after': '12' } });
        return Response.json(error ? { error } : { access_token: 'gho_fixture', token_type: 'bearer' });
      }
      identityReads++;
      if (options.identityNetwork && identityReads === 1) throw TypeError('fetch failed');
      return Response.json({ id: 42, login: options.login ?? 'fixture-user' });
    };
    const flow = await beginNativeCopilotDeviceLogin({ ownerId: 'owner', expectedLogin: 'fixture-user',
      signal: signal.signal, assertOwner: async () => { if (!allowed) throw Error('Owner revoked'); },
      persistCredential: async bytes => { originalBuffer = bytes; persisted = Buffer.from(bytes); } });
    if (options.cancel) flow.cancel();
    if (options.expire) now += 1000000;
    if (options.revoke) allowed = false;
    let result, error;
    try { result = await flow.complete(); } catch (value) { error = value; }
    return { flow, signal, result, error, persisted, originalBuffer, polls, identityReads, delays: [...delays] };
  }

  await t.test('pending and slow_down poll correctly; only native persistence receives credential', async () => {
    const value = await fixture({ errors: ['authorization_pending', 'slow_down'] });
    try {
      assert.deepEqual(value.result, { login: 'fixture-user', githubUserId: '42' });
      assert.equal(value.polls, 3);
      assert.deepEqual(value.delays.filter(ms => ms < 100000), [1000, 1000, 6000]);
      assert.equal(parseCopilotOAuthCredential(value.persisted, 'owner').accessToken, 'gho_fixture');
      assert.throws(() => parseCopilotOAuthCredential(value.persisted, 'another-owner'));
      assert.ok(value.originalBuffer.every(byte => byte === 0));
      assert.equal(getEventListeners(value.signal.signal, 'abort').length, 0);
      value.signal.abort();
      await assert.rejects(value.flow.complete());
    } finally { value.persisted?.fill(0); value.flow.cancel(); }
  });

  await t.test('network interruption and server backoff retain the same bounded device grant', async () => {
    const value = await fixture({ errors: ['network', 'rate-limit'] });
    try {
      assert.deepEqual(value.result, { login: 'fixture-user', githubUserId: '42' });
      assert.equal(value.polls, 3);
      assert.deepEqual(value.delays.filter(ms => ms < 100000), [1000, 6000, 12000]);
    } finally { value.persisted?.fill(0); value.flow.cancel(); }
  });

  await t.test('identity lookup retries in memory without restarting authorization', async () => {
    const value = await fixture({ identityNetwork: true });
    try {
      assert.deepEqual(value.result, { login: 'fixture-user', githubUserId: '42' });
      assert.equal(value.polls, 1);
      assert.equal(value.identityReads, 2);
    } finally { value.persisted?.fill(0); value.flow.cancel(); }
  });

  for (const [name, options] of [
    ['denied authorization', { errors: ['access_denied'] }],
    ['expired device code', { errors: ['expired_token'] }],
    ['different GitHub account', { login: 'wrong-user' }],
    ['cancel before completion', { cancel: true }],
    ['expiry before completion', { expire: true }],
    ['owner revocation before completion', { revoke: true }],
  ]) {
    await t.test(name + ' cannot persist a credential', async () => {
      const value = await fixture(options);
      try {
        assert.ok(value.error);
        assert.equal(value.persisted, undefined);
        if (options.cancel || options.expire || options.revoke) assert.equal(value.polls, 0);
        assert.equal(getEventListeners(value.signal.signal, 'abort').length, 0);
      } finally { value.flow.cancel(); }
    });
  }
});
