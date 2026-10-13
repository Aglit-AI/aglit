import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
const read = (name) => readFile(new URL(name, import.meta.url), 'utf8');
const url = (source) =>
  'data:text/javascript;base64,' + Buffer.from(stripTypeScriptTypes(source)).toString('base64');
const channelUrl = url(await read('../../../crypto/src/remote-channel-binding.ts'));
const { bindRemoteResponse, createRemoteFrameEncoder } = await import(channelUrl);
const { decodeRemoteHttpResponse } = await import(
  url(
    (await read('../../../crypto/src/remote-http-channel.ts')).replace(
      "'./remote-channel-binding'",
      JSON.stringify(channelUrl)
    )
  )
);
const { buildRemoteSessionHeaders } = await import(
  url(await read('../../../crypto/src/remote-session-client.ts'))
);
const source = stripTypeScriptTypes(await read('./remoteSessionApi.ts'))
  .replace(/^import[\s\S]*?from\s+['"][^'"]+['"];\s*/gm, '')
  .replace(/^export\s*\{[\s\S]*?\}\s*from\s+['"][^'"]+['"];\s*/gm, '')
  .replace(/\bexport\s+(?=(?:async\s+)?(?:const|function))/g, '');
function fixture() {
  const key = randomBytes(32);
  let token = 'session-token',
    device = 'device-a',
    keyAvailable = true,
    account = 'alice@example.com',
    duringSign = () => {},
    requestNonce = null,
    captured = null,
    context = null;
  const encrypt = (value) => {
    const iv = randomBytes(12),
      cipher = createCipheriv('aes-256-gcm', key, iv);
    const bytes = Buffer.concat([
      cipher.update(JSON.stringify(value)),
      cipher.final(),
      cipher.getAuthTag(),
    ]);
    return {
      _aglitEncrypted: true,
      nonce: iv.toString('base64'),
      ciphertext: bytes.toString('base64'),
    };
  };
  const decrypt = (value) => {
    const bytes = Buffer.from(value.ciphertext, 'base64'),
      cipher = createDecipheriv('aes-256-gcm', key, Buffer.from(value.nonce, 'base64'));
    cipher.setAuthTag(bytes.subarray(-16));
    return JSON.parse(
      Buffer.concat([cipher.update(bytes.subarray(0, -16)), cipher.final()]).toString()
    );
  };
  let respond = () =>
    Response.json(encrypt(bindRemoteResponse({ private: 'result' }, requestNonce, 200)));
  const security = {
    getDerivedAesKeyBase64: async () => (keyAvailable ? 'captured-key' : null),
    encryptPayload: async (value) => encrypt(value),
    decryptPayloadWithAesKeyBase64: async (value, capturedKey) => {
      assert.equal(capturedKey, 'captured-key');
      return decrypt(value);
    },
    isEncryptedEnvelope: (value) => value?._aglitEncrypted === true,
  };
  const deps = {
    APP_CHAT_BASE_URL: 'https://relay.invalid',
    isRemoteSessionSetupRequiredErrorShared: () => false,
    createRuntimeApiClient: () => ({}),
    getLocalAppPublicOrigin: () => '',
    isLocalAppHostname: () => false,
    isLoopbackHostname: () => false,
    webPublicApiSecurity: security,
    getWebRemoteAuthenticationScope: () => JSON.stringify([account, device]),
    getPinnedRemoteDeviceId: () => device,
    getRemoteSessionToken: () => token,
    buildRemoteSessionHeaders,
    decodeRemoteHttpResponse,
    getSigningHeaders: async (body, proof) => {
      requestNonce = randomUUID();
      context = proof;
      await duringSign();
      return {
        'x-aglit-request-nonce': requestNonce,
        'x-aglit-request-signature': 'fixture-proof',
      };
    },
    fetch: async (target, init) => {
      captured = { target, init };
      return respond();
    },
  };
  const api = new Function(
    ...Object.keys(deps),
    source + ';return {fetchRemoteSessionResponse,fetchRemoteSessionJson};'
  )(...Object.values(deps));
  return {
    ...api,
    encrypt,
    decrypt,
    get context() {
      return context;
    },
    get request() {
      return captured;
    },
    get nonce() {
      return requestNonce;
    },
    set account(v) {
      account = v;
    },
    set duringSign(fn) {
      duringSign = fn;
    },
    set respond(fn) {
      respond = fn;
    },
    set device(v) {
      device = v;
    },
    set token(v) {
      token = v;
    },
    set keyAvailable(v) {
      keyAvailable = v;
    },
  };
}
test('web adapter encrypts mutations and signs the final device-scoped URL before dispatch', async () => {
  const f = fixture();
  assert.deepEqual(
    await f.fetchRemoteSessionJson('/remote-access/api/chats', {
      method: 'POST',
      body: { text: 'private-canary' },
    }),
    { private: 'result' }
  );
  assert.equal(f.request.init.body.includes('private-canary'), false);
  assert.deepEqual(f.decrypt(JSON.parse(f.request.init.body)), { text: 'private-canary' });
  assert.equal(f.context.path, 'https://relay.invalid/remote-access/api/chats?deviceId=device-a');
  assert.equal(f.context.method, 'POST');
  assert.equal(f.context.sessionToken, 'session-token');
  assert.equal(f.request.init.redirect, 'error');
});
test('web adapter rejects unverified keys, wrong origin, plaintext success, and replies from another request', async () => {
  const noKey = fixture();
  noKey.keyAvailable = false;
  await assert.rejects(
    () => noKey.fetchRemoteSessionJson('/remote-access/api/chats'),
    /encryption key/
  );
  assert.equal(noKey.request, null);
  const wrong = fixture();
  await assert.rejects(
    () => wrong.fetchRemoteSessionJson('https://attacker.invalid/remote-access/api/chats'),
    /path required/
  );
  assert.equal(wrong.request, null);
  const raw = fixture();
  raw.respond = () => Response.json({ private: 'raw' });
  await assert.rejects(
    () => raw.fetchRemoteSessionJson('/remote-access/api/chats'),
    /Unauthenticated/
  );
  const replay = fixture();
  let cached;
  replay.respond = () => {
    cached ??= replay.encrypt(bindRemoteResponse({ private: 'old' }, replay.nonce, 200));
    return Response.json(cached);
  };
  await replay.fetchRemoteSessionJson('/remote-access/api/chats');
  await assert.rejects(
    () => replay.fetchRemoteSessionJson('/remote-access/api/chats'),
    /channel authentication/
  );
});
test('web stream adapter authenticates every event and requires the encrypted terminal record', async () => {
  const f = fixture();
  let terminate = true;
  f.respond = () => {
    const frames = createRemoteFrameEncoder({
      channel: 'http',
      direction: 'response',
      requestNonce: f.nonce,
      httpStatus: 200,
    });
    const records = [frames.encode({ type: 'sessions', sessions: [] })];
    if (terminate) records.push(frames.close());
    return new Response(
      records.map((record) => 'data: ' + JSON.stringify(f.encrypt(record)) + '\n\n').join(''),
      { headers: { 'content-type': 'text/event-stream' } }
    );
  };
  const good = await f.fetchRemoteSessionResponse('/remote-access/api/chats/stream');
  assert.match(await good.text(), /"type":"sessions"/);
  terminate = false;
  const truncated = await f.fetchRemoteSessionResponse('/remote-access/api/chats/stream');
  await assert.rejects(() => truncated.text(), /channel authentication/);
});

test('web adapter cancels an in-flight account, device or session switch before dispatch', async () => {
  for (const field of ['account', 'device', 'token']) {
    const f = fixture();
    f.duringSign = () => {
      f[field] = 'other-identity';
    };
    await assert.rejects(
      () => f.fetchRemoteSessionJson('/remote-access/api/chats'),
      /changed before dispatch/
    );
    assert.equal(f.request, null);
  }
});

test('web adapter refuses old-account responses and stream frames after an account switch', async () => {
  const request = fixture();
  request.respond = () => {
    request.account = 'new-account';
    return Response.json(
      request.encrypt(bindRemoteResponse({ private: 'old-account' }, request.nonce, 200))
    );
  };
  await assert.rejects(
    () => request.fetchRemoteSessionJson('/remote-access/api/chats'),
    /changed before dispatch or response delivery/
  );
  const stream = fixture();
  let sendFrame;
  stream.respond = () =>
    new Response(
      new ReadableStream({
        start(controller) {
          sendFrame = () => {
            const frames = createRemoteFrameEncoder({
              channel: 'http',
              direction: 'response',
              requestNonce: stream.nonce,
              httpStatus: 200,
            });
            controller.enqueue(
              new TextEncoder().encode(
                'data: ' +
                  JSON.stringify(stream.encrypt(frames.encode({ private: 'old-account' }))) +
                  '\n\n'
              )
            );
            controller.close();
          };
        },
      }),
      { headers: { 'content-type': 'text/event-stream' } }
    );
  const response = await stream.fetchRemoteSessionResponse('/remote-access/api/chats/stream');
  stream.account = 'new-account';
  sendFrame();
  await assert.rejects(() => response.text(), /changed before dispatch or response delivery/);
});
