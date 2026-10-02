/** @jest-environment node */
import { requestScopedRemoteRaw, requestScopedRemoteJson } from './scoped-remote-request';
import { ChatHydrationDiagnostics } from './chatHydrationDiagnostics';

jest.mock('../config/api-auth-storage', () => ({
  getRemotePublicApiAuthHeaders: () => ({ Authorization: 'account-auth' }),
  getRemoteUserEmail: () => 'owner@example.com',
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

it('authenticates and decrypts proof bytes on the explicit device and preserves missing status', async () => {
  const oldFetch = global.fetch;
  const oldWindow = (global as any).window;
  const oldCrypto = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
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
  const fetcher = jest
    .fn()
    .mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          authenticated: true,
          sessionToken: 'mike-token',
          serverEncryptionPublicKey: 'cHVibGlj',
        }),
        { headers: { 'Content-Type': 'application/json' } }
      )
    )
    .mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          encrypted: true,
          decoded: {
            _binary: true,
            data: Buffer.from('proof-image').toString('base64'),
            contentType: 'image/png',
          },
        }),
        { headers: { 'Content-Type': 'application/json' } }
      )
    )
    .mockResolvedValueOnce(new Response('missing', { status: 404 }));
  global.fetch = fetcher;
  try {
    const path = '/session-assets/mike/session/proof.png?deviceId=mike';
    const response = await requestScopedRemoteRaw({ deviceId: 'mike' }, path);
    expect(fetcher.mock.calls[0][0].searchParams.get('deviceId')).toBe('mike');
    expect(fetcher.mock.calls[1][1].headers['X-Aglit-Remote-Session']).toBe('mike-token');
    expect(response.headers.get('Content-Type')).toBe('image/png');
    expect(await response.text()).toBe('proof-image');
    const missing = await requestScopedRemoteRaw({ deviceId: 'mike' }, path);
    expect(missing.status).toBe(404);
    expect(fetcher).toHaveBeenCalledTimes(3);
    fetcher.mockResolvedValueOnce(
      new Response(
        'data: {"encrypted":true,"decoded":{"type":"message","text":"Mike reply"}}\n\n',
        { headers: { 'content-type': 'text/event-stream', 'x-aglit-encrypted': '1' } }
      )
    );
    const stream = await requestScopedRemoteRaw(
      { deviceId: 'mike' },
      '/chats/stream?deviceId=mike',
      {
        method: 'POST',
        body: { sessionId: 'manager-chat', agentId: 'mike' },
        sessionId: 'manager-chat',
        headers: { Accept: 'text/event-stream' },
      }
    );
    expect(fetcher.mock.calls[3][1].method).toBe('POST');
    expect(fetcher.mock.calls[3][1].headers['X-Aglit-Remote-Session']).toBe('mike-token');
    expect(fetcher.mock.calls[3][1].headers['X-Aglit-Runtime-Session-Id']).toBe('manager-chat');
    expect(stream.headers.get('x-aglit-encrypted')).toBe(null);
    expect(await stream.text()).toBe('data: {"type":"message","text":"Mike reply"}\n\n');
    const diagnostic = new ChatHydrationDiagnostics({
      deviceId: 'mike',
      sessionId: 'manager-chat',
      agentId: 'mike',
      workspaceId: 'workspace',
    });
    const conversation = { messages: [{ content: 'private chat content' }], toolExecutions: [] };
    fetcher.mockResolvedValueOnce(
      new Response(JSON.stringify({ encrypted: true, decoded: { conversation } }), {
        headers: { 'content-type': 'application/json' },
      })
    );
    const hydrated = await requestScopedRemoteJson<any>(
      { deviceId: 'mike' },
      '/chats/manager-chat',
      'GET',
      undefined,
      {
        hydrationDiagnostics: diagnostic,
      }
    );
    expect(hydrated.conversation).toEqual(conversation);
    expect(JSON.parse(diagnostic.snapshot()).events.map((event: any) => event.phase)).toEqual([
      'headers',
      'body_read_started',
      'body_read_complete',
      'json_parse_complete',
      'decrypt_started',
      'decrypt_complete',
    ]);
    expect(diagnostic.snapshot()).not.toContain('private chat content');
    fetcher.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'Forbidden' }), {
        status: 403,
        headers: { 'content-type': 'application/json' },
      })
    );
    await expect(
      requestScopedRemoteJson({ deviceId: 'mike' }, '/chats/manager-chat', 'GET', undefined, {
        hydrationDiagnostics: diagnostic,
      })
    ).rejects.toMatchObject({ status: 403 });
    expect(fetcher).toHaveBeenCalledTimes(6);
  } finally {
    global.fetch = oldFetch;
    (global as any).window = oldWindow;
    if (oldCrypto) Object.defineProperty(globalThis, 'crypto', oldCrypto);
  }
});
