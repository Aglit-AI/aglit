/** @jest-environment jsdom */

import { ReadableStream, TransformStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';

import { requestScopedRemoteJson, requestScopedRemoteRaw } from './scoped-remote-request';
import {
  readScopedConnectionCache,
  deleteScopedConnectionCache,
} from './scoped-remote-connection-cache';

jest.mock('./scoped-remote-connection-cache', () => ({
  ...jest.requireActual('./scoped-remote-connection-cache'),
  readScopedConnectionCache: jest.fn(async () => null),
  persistScopedConnectionCache: jest.fn(async () => {}),
  deleteScopedConnectionCache: jest.fn(async () => {}),
}));
beforeEach(() => {
  (readScopedConnectionCache as jest.Mock).mockReset().mockResolvedValue(null);
  (deleteScopedConnectionCache as jest.Mock).mockClear();
});

// jsdom supplies the browser DOM; use the project's fetch implementation for actual
// Response bodies and SSE streams instead of a partial response mock.
const oldFetchGlobals = {
  Response: globalThis.Response,
  Headers: globalThis.Headers,
  ReadableStream: globalThis.ReadableStream,
  TransformStream: globalThis.TransformStream,
  MessageChannel: globalThis.MessageChannel,
  MessagePort: globalThis.MessagePort,
};
Object.assign(globalThis, { ReadableStream, TransformStream, MessageChannel, MessagePort });
const { Response, Headers } = require('undici');
Object.assign(globalThis, { Response, Headers });
const oldTimeout = Object.getOwnPropertyDescriptor(AbortSignal, 'timeout');
Object.defineProperty(AbortSignal, 'timeout', {
  configurable: true,
  value: () => new AbortController().signal,
});
afterAll(() => {
  Object.assign(globalThis, oldFetchGlobals);
  if (oldTimeout) Object.defineProperty(AbortSignal, 'timeout', oldTimeout);
  else delete (AbortSignal as any).timeout;
});

let mockAccount = 'owner@example.com';
jest.mock('../config/api-auth-storage', () => ({
  getRemotePublicApiAuthHeaders: () => ({ Authorization: 'account-auth' }),
  getRemoteUserEmail: () => mockAccount,
}));
jest.mock('@aglit-ai/crypto/browser-remote-session-encryption', () => ({
  generateEncryptionKeyPair: async () => ({ privateKey: {}, publicKeyBase64: 'public' }),
}));
jest.mock('@aglit-ai/crypto/request-signing', () => ({
  generateKeyPair: async () => ({ privateKey: {}, publicKeyBase64: 'signing', algorithm: 'test' }),
  signRequestWithKey: async () => 'target-device-signature',
}));
jest.mock('@aglit-ai/crypto/remote-session-crypto', () => ({
  encryptRemoteSessionPayload: (body: unknown) => body,
  isRemoteSessionEncryptedPayload: (body: any) => body?.encrypted === true,
  decryptRemoteSessionPayload: (_key: unknown, body: any) => body.decoded,
  remoteSessionBase64ToBytes: (value: string) => new Uint8Array(Buffer.from(value, 'base64')),
}));
jest.mock('@aglit-ai/crypto/remote-session', () => ({
  buildRemoteSessionHeaders: ({ headers, remoteSessionToken }: any) => ({
    ...headers,
    'X-Aglit-Remote-Session': remoteSessionToken,
  }),
}));

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const auth = (sessionToken: string) =>
  json({ authenticated: true, sessionToken, serverEncryptionPublicKey: 'cHVibGlj' });

const cachedConnection = {
  token: 'cached-token',
  clientInstanceId: 'cached-client',
  signingKey: {},
  aesKey: new Uint8Array(32),
};
it('reuses cached independent credentials while making a fresh protected chat read', async () => {
  (readScopedConnectionCache as jest.Mock).mockResolvedValueOnce(cachedConnection);
  fetcher.mockResolvedValueOnce(
    json({ encrypted: true, decoded: { conversation: { id: 'cached-chat' } } })
  );
  await expect(
    requestScopedRemoteJson(
      { deviceId: 'cached-employee' },
      '/chats/cached-chat',
      'GET',
      undefined,
      { sessionId: 'retained-chat', cache: 'no-store' }
    )
  ).resolves.toEqual({ conversation: { id: 'cached-chat' } });
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(fetcher.mock.calls[0][1].headers['X-Aglit-Remote-Session']).toBe('cached-token');
  expect(fetcher.mock.calls[0][1].cache).toBe('no-store');
  expect(readScopedConnectionCache).toHaveBeenCalledWith(
    JSON.stringify([mockAccount, 'cached-employee', 'retained-chat'])
  );
});
it('repairs expired cached credentials once without rereading the stale disk entry', async () => {
  (readScopedConnectionCache as jest.Mock).mockResolvedValueOnce(cachedConnection);
  fetcher
    .mockResolvedValueOnce(json({ error: 'Session expired' }, 401))
    .mockResolvedValueOnce(auth('new-token'))
    .mockResolvedValueOnce(json({ encrypted: true, decoded: { ok: true } }));
  await expect(
    requestScopedRemoteJson(
      { deviceId: 'expired-cached-employee' },
      '/chats/chat',
      'GET',
      undefined
    )
  ).resolves.toEqual({ ok: true });
  expect(fetcher).toHaveBeenCalledTimes(3);
  expect(readScopedConnectionCache).toHaveBeenCalledTimes(1);
  expect(deleteScopedConnectionCache).toHaveBeenCalledWith(
    JSON.stringify([mockAccount, 'expired-cached-employee', null])
  );
});
it('never authenticates around a permission denial for cached credentials', async () => {
  (readScopedConnectionCache as jest.Mock).mockResolvedValueOnce(cachedConnection);
  fetcher.mockResolvedValueOnce(json({ encrypted: true, decoded: { error: 'Denied' } }, 403));
  await expect(
    requestScopedRemoteJson({ deviceId: 'denied-cached-employee' }, '/chats/chat', 'GET', undefined)
  ).rejects.toMatchObject({ status: 403 });
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(deleteScopedConnectionCache).toHaveBeenCalledWith(
    JSON.stringify([mockAccount, 'denied-cached-employee', null])
  );
});

it('decrypts an encrypted failure before exposing its status and recovery reason', async () => {
  fetcher.mockResolvedValueOnce(auth('token')).mockResolvedValueOnce(
    json(
      {
        encrypted: true,
        decoded: { error: 'Ambiguous session ownership; specify agentId' },
      },
      500
    )
  );
  await expect(
    requestScopedRemoteJson({ deviceId: 'mike' }, '/chats/standup?deviceId=mike', 'GET', undefined)
  ).rejects.toMatchObject({
    status: 500,
    message: 'Ambiguous session ownership; specify agentId',
    body: { error: 'Ambiguous session ownership; specify agentId' },
  });
  expect(fetcher).toHaveBeenCalledTimes(2);
});

let fetcher: jest.Mock;
let oldFetch: typeof fetch;
let oldWindow: unknown;
let oldCrypto: PropertyDescriptor | undefined;
let accountNumber = 0;
beforeEach(() => {
  oldFetch = global.fetch;
  oldWindow = (global as any).window;
  oldCrypto = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  mockAccount = `owner-${++accountNumber}@example.com`;
  (global as any).window = { location: { origin: 'https://console.aglit.app' } };
  Object.defineProperty(globalThis, 'crypto', {
    configurable: true,
    value: {
      randomUUID: () => 'request-id',
      subtle: {
        importKey: async () => ({}),
        deriveBits: async () => new ArrayBuffer(32),
        digest: async () => new ArrayBuffer(32),
      },
    },
  });
  fetcher = jest.fn();
  global.fetch = fetcher;
});

it('transports an asset reference in the protected POST body without filenames in its URL', async () => {
  fetcher
    .mockResolvedValueOnce(auth('asset-session'))
    .mockResolvedValueOnce(
      json({
        encrypted: true,
        decoded: {
          _binary: true,
          contentType: 'text/plain',
          data: Buffer.from('private').toString('base64'),
        },
      })
    );
  const response = await requestScopedRemoteRaw(
    { deviceId: 'other-device' },
    '/remote-access/api/session-assets/agent/chat/secret.txt?deviceId=other-device&raw=1'
  );
  const [url, options] = fetcher.mock.calls[1];
  expect(url).toBe('/remote-access/api/assets/read?deviceId=other-device');
  expect(options.method).toBe('POST');
  // Encryption is mocked by this transport suite; real ciphertext is checked by the router suite.
  expect(JSON.parse(options.body).reference).toContain('secret.txt');
  expect(await response.text()).toBe('private');
});

it('loads a newly selected employee chat through its own handshake without a provider pin', async () => {
  fetcher.mockResolvedValueOnce(auth('agle-session')).mockResolvedValueOnce(
    json({
      encrypted: true,
      decoded: { conversation: { id: 'mobile-scenes', agentId: 'aglit-agle-agent' } },
    })
  );
  const result = await requestScopedRemoteJson<{ conversation: { id: string } }>(
    { deviceId: 'agle' },
    '/chats/mobile-scenes?deviceId=agle&agentId=aglit-agle-agent',
    'GET',
    undefined,
    { cache: 'no-store' }
  );
  expect(result.conversation.id).toBe('mobile-scenes');
  expect(fetcher.mock.calls[0][1].headers['X-Aglit-Runtime-Session-Id']).toBeUndefined();
  expect(fetcher.mock.calls[1][1].headers['X-Aglit-Remote-Session']).toBe('agle-session');
  expect(fetcher.mock.calls[1][1].cache).toBe('no-store');
});

it.each(['text/plain', 'application/json'])(
  'refuses successful plaintext asset responses (%s)',
  async contentType => {
    fetcher
      .mockResolvedValueOnce(auth('asset-session'))
      .mockResolvedValueOnce(
        new Response(
          contentType === 'application/json' ? JSON.stringify({ data: 'private' }) : 'private',
          { headers: { 'Content-Type': contentType } }
        )
      );
    await expect(
      requestScopedRemoteRaw(
        { deviceId: 'other-device' },
        '/remote-access/api/session-assets/agent/chat/secret.txt'
      )
    ).rejects.toThrow('Unencrypted asset response refused');
  }
);
afterEach(() => {
  global.fetch = oldFetch;
  (global as any).window = oldWindow;
  if (oldCrypto) Object.defineProperty(globalThis, 'crypto', oldCrypto);
});

it('authenticates and decrypts proof bytes on the explicit device and preserves missing status', async () => {
  fetcher
    .mockResolvedValueOnce(auth('mike-token'))
    .mockResolvedValueOnce(
      json({
        encrypted: true,
        decoded: {
          _binary: true,
          data: Buffer.from('proof-image').toString('base64'),
          contentType: 'image/png',
        },
      })
    )
    .mockResolvedValueOnce(new Response('missing', { status: 404 }));
  const path = '/session-assets/mike/session/proof.png?deviceId=mike';
  const response = await requestScopedRemoteRaw({ deviceId: 'mike' }, path);
  expect(fetcher.mock.calls[0][0].searchParams.get('deviceId')).toBe('mike');
  expect(fetcher.mock.calls[1][1].headers['X-Aglit-Remote-Session']).toBe('mike-token');
  expect(response.headers.get('Content-Type')).toBe('image/png');
  expect(await response.text()).toBe('proof-image');
  const missing = await requestScopedRemoteRaw({ deviceId: 'mike' }, path);
  expect(missing.status).toBe(404);
  expect(fetcher).toHaveBeenCalledTimes(3);
  fetcher
    .mockResolvedValueOnce(auth('manager-token'))
    .mockResolvedValueOnce(
      new Response(
        'data: {"encrypted":true,"decoded":{"type":"message","text":"Mike reply"}}\n\n',
        { headers: { 'content-type': 'text/event-stream', 'x-aglit-encrypted': '1' } }
      )
    );
  const stream = await requestScopedRemoteRaw({ deviceId: 'mike' }, '/chats/stream?deviceId=mike', {
    method: 'POST',
    body: { sessionId: 'manager-chat', agentId: 'mike' },
    sessionId: 'manager-chat',
    headers: { Accept: 'text/event-stream' },
  });
  expect(fetcher.mock.calls[3][1].headers['X-Aglit-Runtime-Session-Id']).toBe('manager-chat');
  expect(fetcher.mock.calls[4][1].method).toBe('POST');
  expect(fetcher.mock.calls[4][1].headers['X-Aglit-Remote-Session']).toBe('manager-token');
  expect(fetcher.mock.calls[4][1].headers['X-Aglit-Runtime-Session-Id']).toBe('manager-chat');
  expect(stream.headers.get('x-aglit-encrypted')).toBe(null);
  expect(await stream.text()).toBe('data: {"type":"message","text":"Mike reply"}\n\n');
});

it.each([200, 401])(
  'repairs a cached credential on the first submission and bounds retries (second status %i)',
  async status => {
    const path = '/remote-access/api/tools/execute?deviceId=mike';
    const scope = { deviceId: 'mike' };
    const options = { sessionId: 'task-2568' };
    fetcher.mockResolvedValueOnce(auth('old-token')).mockResolvedValueOnce(json({ ready: true }));
    await requestScopedRemoteJson(
      scope,
      '/chats/task-2568?deviceId=mike',
      'GET',
      undefined,
      options
    );
    const request = {
      id: 'queue:task-2568:original-id',
      params: { arguments: { message: 'continue', client_message_id: 'original-id' } },
      context: { agentId: 'mike', sessionId: 'task-2568' },
    };
    fetcher
      .mockResolvedValueOnce(json({ reason: 'invalid_session' }, 401))
      .mockResolvedValueOnce(auth('fresh-token'))
      .mockResolvedValueOnce(
        json(status === 200 ? { accepted: true } : { reason: 'invalid_session' }, status)
      );
    const delivery = requestScopedRemoteJson(scope, path, 'POST', request, options);
    if (status === 200) await expect(delivery).resolves.toEqual({ accepted: true });
    else await expect(delivery).rejects.toMatchObject({ status: 401 });
    expect(fetcher).toHaveBeenCalledTimes(5);
    const first = fetcher.mock.calls[2];
    const retry = fetcher.mock.calls[4];
    expect(first[0]).toBe(path);
    expect(retry[0]).toBe(path);
    expect(first[1].headers['X-Aglit-Remote-Session']).toBe('old-token');
    expect(retry[1].headers['X-Aglit-Remote-Session']).toBe('fresh-token');
    expect(JSON.parse(first[1].body)).toEqual(JSON.parse(retry[1].body));
    expect(JSON.parse(retry[1].body).params.arguments.client_message_id).toBe('original-id');
    expect(fetcher.mock.calls[3][0].searchParams.get('deviceId')).toBe('mike');
    expect(fetcher.mock.calls[3][1].headers['X-Aglit-Runtime-Session-Id']).toBe('task-2568');
  }
);

it('keeps authentication separate for chats served by different runtime generations', async () => {
  fetcher
    .mockResolvedValueOnce(auth('old-generation'))
    .mockResolvedValueOnce(json({ ok: true }))
    .mockResolvedValueOnce(auth('new-generation'))
    .mockResolvedValueOnce(json({ ok: true }))
    .mockResolvedValueOnce(json({ ok: true }));
  for (const sessionId of ['running-chat', 'new-chat', 'running-chat']) {
    await requestScopedRemoteJson({ deviceId: 'mike' }, '/chats?deviceId=mike', 'GET', undefined, {
      sessionId,
    });
  }
  expect(fetcher).toHaveBeenCalledTimes(5);
  expect(fetcher.mock.calls[0][1].headers['X-Aglit-Runtime-Session-Id']).toBe('running-chat');
  expect(fetcher.mock.calls[2][1].headers['X-Aglit-Runtime-Session-Id']).toBe('new-chat');
  expect(fetcher.mock.calls[4][1].headers['X-Aglit-Remote-Session']).toBe('old-generation');
});

it('surfaces permission denial without reauthenticating', async () => {
  fetcher
    .mockResolvedValueOnce(auth('mike-token'))
    .mockResolvedValueOnce(json({ reason: 'forbidden' }, 403));
  await expect(
    requestScopedRemoteJson({ deviceId: 'mike' }, '/tools?deviceId=mike', 'POST', {})
  ).rejects.toMatchObject({ status: 403 });
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it('does not start auth recovery after the caller cancels', async () => {
  const controller = new AbortController();
  fetcher.mockResolvedValueOnce(auth('mike-token')).mockImplementationOnce(async () => {
    controller.abort();
    return json({ reason: 'invalid_session' }, 401);
  });
  await expect(
    requestScopedRemoteJson(
      { deviceId: 'mike' },
      '/tools?deviceId=mike',
      'POST',
      {},
      { signal: controller.signal }
    )
  ).rejects.toMatchObject({ name: 'AbortError' });
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it('authenticates each device and never borrows another device credential on reload', async () => {
  fetcher
    .mockResolvedValueOnce(auth('mike-team-one'))
    .mockResolvedValueOnce(json({ ok: true }))
    .mockResolvedValueOnce(auth('mike-team-two'))
    .mockResolvedValueOnce(json({ ok: true }))
    .mockResolvedValueOnce(json({ ok: true }));
  for (const deviceId of ['mike', 'miki', 'mike']) {
    await requestScopedRemoteJson(
      { deviceId },
      `/chats/saved?deviceId=${deviceId}`,
      'GET',
      undefined,
      { sessionId: 'saved' }
    );
  }
  expect(fetcher).toHaveBeenCalledTimes(5);
  expect(fetcher.mock.calls[0][0].searchParams.get('deviceId')).toBe('mike');
  expect(fetcher.mock.calls[2][0].searchParams.get('deviceId')).toBe('miki');
  expect(fetcher.mock.calls[4][1].headers['X-Aglit-Remote-Session']).toBe('mike-team-one');
});

it.each(['handshake', 'chat'])('bounds a stalled %s within the route read budget', async stage => {
  jest.useFakeTimers();
  const previous = AbortSignal.timeout;
  Object.defineProperty(AbortSignal, 'timeout', { configurable: true, value: (ms: number) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException('Request timed out', 'TimeoutError')), ms);
    return controller.signal;
  } });
  try {
    if (stage === 'chat') fetcher.mockResolvedValueOnce({
      ok: true, status: 200,
      json: async () => ({ authenticated: true, sessionToken: 'bounded-token', serverEncryptionPublicKey: 'cHVibGlj' }),
    });
    fetcher.mockImplementationOnce((_url: unknown, options: { signal: AbortSignal }) => new Promise((_, reject) => {
      options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true });
    }));
    const read = requestScopedRemoteJson({ deviceId: `bounded-${stage}` }, '/chats/session', 'GET', undefined, { timeoutMs: 8_000 });
    const assertion = expect(read).rejects.toMatchObject({ name: 'TimeoutError' });
    await jest.advanceTimersByTimeAsync(8_000);
    await assertion;
    expect(fetcher).toHaveBeenCalledTimes(stage === 'chat' ? 2 : 1);
  } finally {
    Object.defineProperty(AbortSignal, 'timeout', { configurable: true, value: previous });
    jest.useRealTimers();
  }
});

it('does not let a short chat deadline cancel a shared handshake needed by another read', async () => {
  jest.useFakeTimers();
  const previous = AbortSignal.timeout;
  Object.defineProperty(AbortSignal, 'timeout', {
    configurable: true,
    value: (ms: number) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(new DOMException('Request timed out', 'TimeoutError')), ms);
      return controller.signal;
    },
  });
  try {
    fetcher.mockImplementationOnce((_url: unknown, options: { signal: AbortSignal }) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => resolve(auth('shared-deadline-token')), 12_000);
        options.signal.addEventListener('abort', () => {
          clearTimeout(timer);
          reject(options.signal.reason);
        }, { once: true });
      })
    ).mockResolvedValueOnce(json({ ok: true }));
    const scope = { deviceId: 'shared-deadline-employee' };
    const short = requestScopedRemoteJson(scope, '/chats/saved', 'GET', undefined,
      { sessionId: 'same-runtime', timeoutMs: 8_000 });
    const shortResult = expect(short).rejects.toMatchObject({ name: 'TimeoutError' });
    const long = requestScopedRemoteJson(scope, '/chats/saved', 'GET', undefined,
      { sessionId: 'same-runtime', timeoutMs: 30_000 });
    const longResult = expect(long).resolves.toEqual({ ok: true });
    await jest.advanceTimersByTimeAsync(8_000);
    await shortResult;
    await jest.advanceTimersByTimeAsync(4_000);
    await longResult;
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls[1][1].headers['X-Aglit-Remote-Session']).toBe('shared-deadline-token');
  } finally {
    Object.defineProperty(AbortSignal, 'timeout', { configurable: true, value: previous });
    jest.useRealTimers();
  }
});
