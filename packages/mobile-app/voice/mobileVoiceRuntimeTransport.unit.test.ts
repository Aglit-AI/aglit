/// <reference types="jest" />
import { RuntimeApiEndpoint } from '@aglit-ai/types';
import { createMobileVoiceRuntimeTransport } from './mobileVoiceRuntimeTransport';
import {
  prepareSignedRemoteSessionRequest,
  prepareEncryptedRemoteSessionRequest,
  decryptRemoteSessionPayload,
} from '@aglit-ai/public-api-client/mobile-remote-session-client';

jest.mock('@aglit-ai/public-api-client', () => ({
  isRemoteSessionSetupRequiredReason: (reason: string) =>
    ['e2e_decrypt_failed', 'client_key_mismatch', 'no_encryption_key'].includes(reason),
}));
jest.mock('@aglit-ai/public-api-client/mobile-remote-session-client', () => ({
  prepareSignedRemoteSessionRequest: jest.fn((body, provider) => ({
    headers: {
      Signature: provider.signing.privateKeyBase64,
      'Content-Type': 'application/json',
    },
    jsonBody: body,
  })),
  prepareEncryptedRemoteSessionRequest: jest.fn((body, provider) => ({
    headers: { Signature: provider.signing.privateKeyBase64 },
    jsonBody: { _aglitEncrypted: true, original: body },
  })),
  isRemoteSessionEncryptedPayload: (payload: any) => payload?._aglitEncrypted === true,
  deriveRemoteSessionAesKeyFromEcdh: (keys: any) => keys.serverPublicKeyBase64,
  decryptRemoteSessionPayload: jest.fn((_key, envelope) => envelope.original),
}));
const scope = {
  agentId: 'employee',
  sessionId: 'chat',
  deviceId: 'device',
};
const turn = {
  accountId: 'account-a',
  scope,
  text: 'Real completed speech',
  clientMessageId: 'turn-1',
  createdAt: 1,
};
const reply = (payload: unknown, status = 200) =>
  ({
    ok: status === 200,
    status,
    json: async () => payload,
    clone() {
      return this;
    },
  }) as Response;
describe('native scoped runtime authorization', () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });
  let account: string,
    provider: any,
    fetcher: jest.Mock,
    urls: jest.Mock,
    transport: ReturnType<typeof createMobileVoiceRuntimeTransport>;
  beforeEach(() => {
    jest.clearAllMocks();
    account = 'account-a';
    provider = {
      signing: { privateKeyBase64: 'existing-signing-key' },
      encryption: {
        privateKeyBase64: 'existing-ecdh-key',
        serverPublicKeyBase64: 'device-server-key',
      },
      remoteSessionToken: 'existing-session',
    };
    fetcher = jest.fn();
    globalThis.fetch = fetcher;
    urls = jest.fn((_scope, endpoint) => 'https://authorized.example/' + endpoint);
    transport = createMobileVoiceRuntimeTransport({
      getAccountId: () => account,
      resolveCredentials: () => ({ accountId: account, provider }),
      url: urls,
      refreshAccessTokenSafely: async () => {},
    });
  });
  it('signs GET without an encrypted GET body and bounds full history fields', async () => {
    fetcher.mockResolvedValue(
      reply({
        success: true,
        conversation: { id: 'chat', agentId: 'employee' },
      })
    );
    await transport.readConversation(scope, new AbortController().signal);
    const options = fetcher.mock.calls[0][1];
    expect(options.method).toBe('GET');
    expect(options.body).toBeUndefined();
    expect(options.headers.Signature).toBe('existing-signing-key');
    expect(options.headers['Content-Type']).toBeUndefined();
    expect(prepareEncryptedRemoteSessionRequest).not.toHaveBeenCalled();
    expect(urls.mock.calls[0][3]).not.toHaveProperty('workspaceId');
    expect(urls).toHaveBeenCalledWith(
      scope,
      RuntimeApiEndpoint.GET_CHAT,
      { sessionId: 'chat' },
      expect.objectContaining({
        deviceId: 'device',
        includeFullToolData: false,
        messageLimit: 100,
      })
    );
  });
  it('encrypts canonical durable queue delivery with exact scope and stable retry identity', async () => {
    fetcher.mockResolvedValue(
      reply({
        result: {
          isError: false,
          _meta: { action: 'queue_message', sessionId: 'chat' },
        },
      })
    );
    await transport.deliver(turn, new AbortController().signal);
    const request = JSON.parse(fetcher.mock.calls[0][1].body).original;
    expect(request.params.name).toBe('p1_chat');
    expect(request.params.arguments).toMatchObject({
      action: 'queue_message',
      agent_id: 'employee',
      session_id: 'chat',
      client_message_id: 'turn-1',
      message: turn.text,
      resume_inactive_session: true,
      __userInitiated: true,
    });
    expect(request.context).toMatchObject({
      agentId: 'employee',
      sessionId: 'chat',
    });
    expect(prepareEncryptedRemoteSessionRequest).toHaveBeenCalled();
    expect(prepareSignedRemoteSessionRequest).not.toHaveBeenCalled();
    expect(urls.mock.calls[0][3]).not.toHaveProperty('workspaceId');
  });
  it('rejects missing native keys before any unsigned request', async () => {
    provider.signing = null;
    await expect(
      transport.readConversation(scope, new AbortController().signal)
    ).rejects.toMatchObject({ status: 401 });
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('rejects a chat ownership mismatch', async () => {
    fetcher.mockResolvedValue(
      reply({
        success: true,
        conversation: { id: 'other-chat', agentId: 'employee' },
      })
    );
    await expect(
      transport.readConversation(scope, new AbortController().signal)
    ).rejects.toMatchObject({ status: 403 });
  });
  it('requires a scoped durable receipt before deleting an outbox item', async () => {
    fetcher.mockResolvedValue(reply({ success: true, sessionId: 'chat' }));
    await expect(transport.deliver(turn, new AbortController().signal)).rejects.toMatchObject({
      status: 502,
    });
  });
  it('uses request-bound response keys even if selection material changes while fetching', async () => {
    fetcher.mockImplementation(async () => {
      provider = {
        ...provider,
        encryption: {
          ...provider.encryption,
          serverPublicKeyBase64: 'another-device-key',
        },
      };
      return reply({
        _aglitEncrypted: true,
        original: {
          success: true,
          conversation: { id: 'chat', agentId: 'employee' },
        },
      });
    });
    await transport.readConversation(scope, new AbortController().signal);
    expect(decryptRemoteSessionPayload).toHaveBeenCalledWith(
      'device-server-key',
      expect.anything()
    );
  });
  it('repairs an encrypted voice response and retries with the refreshed native keys', async () => {
    const decrypt = decryptRemoteSessionPayload as jest.Mock;
    decrypt.mockImplementationOnce(() => {
      throw new Error('aes/gcm: invalid ghash tag');
    });
    fetcher.mockResolvedValue(
      reply({
        _aglitEncrypted: true,
        original: {
          success: true,
          conversation: { id: 'chat', agentId: 'employee' },
        },
      })
    );
    const repair = jest.fn(async () => {
      provider = {
        ...provider,
        encryption: {
          ...provider.encryption,
          serverPublicKeyBase64: 'repaired-key',
        },
      };
      return true;
    });
    transport = createMobileVoiceRuntimeTransport({
      getAccountId: () => account,
      resolveCredentials: () => ({ accountId: account, provider }),
      url: urls,
      refreshAccessTokenSafely: async () => {},
      repairRemoteSessionAuth: repair,
    });
    await expect(
      transport.readConversation(scope, new AbortController().signal)
    ).resolves.toMatchObject({ id: 'chat' });
    expect(repair).toHaveBeenCalledWith(scope, 'e2e_decrypt_failed');
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(decrypt.mock.calls.slice(-2).map(call => call[0])).toEqual([
      'device-server-key',
      'repaired-key',
    ]);
  });
  it('does not loop or accept an encrypted response when native key repair fails', async () => {
    const decrypt = decryptRemoteSessionPayload as jest.Mock;
    decrypt.mockImplementationOnce(() => {
      throw new Error('aes/gcm: invalid ghash tag');
    });
    fetcher.mockResolvedValue(reply({ _aglitEncrypted: true, original: {} }));
    const repair = jest.fn(async () => false);
    transport = createMobileVoiceRuntimeTransport({
      getAccountId: () => account,
      resolveCredentials: () => ({ accountId: account, provider }),
      url: urls,
      refreshAccessTokenSafely: async () => {},
      repairRemoteSessionAuth: repair,
    });
    await expect(
      transport.readConversation(scope, new AbortController().signal)
    ).rejects.toMatchObject({ code: 'e2e_decrypt_failed' });
    expect(repair).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('rejects replies and retries after the native account changes', async () => {
    fetcher.mockImplementation(async () => {
      account = 'account-b';
      return reply({
        result: { _meta: { action: 'queue_message', sessionId: 'chat' } },
      });
    });
    await expect(transport.deliver(turn, new AbortController().signal)).rejects.toMatchObject({
      status: 401,
    });
  });
});
