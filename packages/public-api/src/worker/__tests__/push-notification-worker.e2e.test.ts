import { beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { webcrypto } from 'crypto';
import app from '../push-notification-worker';

const globalWithCrypto = globalThis as typeof globalThis & { crypto?: Crypto; atob?: (s: string) => string; btoa?: (s: string) => string };

beforeAll(() => {
  if (!globalWithCrypto.crypto) {
    globalWithCrypto.crypto = webcrypto as unknown as Crypto;
  }
  if (!globalWithCrypto.atob) {
    globalWithCrypto.atob = (input: string) => Buffer.from(input, 'base64').toString('binary');
  }
  if (!globalWithCrypto.btoa) {
    globalWithCrypto.btoa = (input: string) => Buffer.from(input, 'binary').toString('base64');
  }
});

const baseEnv = () => ({
  APNS_KEY: 'REDACTED PRIVATE KEY',
  APNS_KEY_ID: 'KEY123',
  APNS_TEAM_ID: 'TEAM123',
  APPLE_BUNDLE_ID: 'ai.aglit.mobile',
  APNS_USE_SANDBOX: 'true',
});

describe('Push notification worker', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
    const cryptoRef = globalWithCrypto.crypto as Crypto;
    jest.spyOn(cryptoRef.subtle, 'importKey').mockResolvedValue({} as CryptoKey);
    jest
      .spyOn(cryptoRef.subtle, 'sign')
      .mockResolvedValue(new Uint8Array([1, 2, 3]).buffer as ArrayBuffer);
  });

  it('returns 503 when APNs secrets are missing', async () => {
    const response = await app.request(
      '/relay',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deviceToken: 'token', title: 'title', body: 'body' }),
      },
      { APNS_KEY: '', APNS_KEY_ID: '', APNS_TEAM_ID: '', APPLE_BUNDLE_ID: '' }
    );

    expect(response.status).toBe(503);
    const payload = (await response.json()) as { success?: boolean };
    expect(payload.success).toBe(false);
  });

  it('rejects invalid JSON payloads', async () => {
    const response = await app.request(
      '/relay',
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{' },
      baseEnv()
    );

    expect(response.status).toBe(400);
    const payload = (await response.json()) as { error?: string };
    expect(payload.error).toBe('Invalid JSON body');
  });

  it('validates required fields', async () => {
    const response = await app.request(
      '/relay',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'title', body: 'body' }),
      },
      baseEnv()
    );

    expect(response.status).toBe(400);
    const payload = (await response.json()) as { error?: string };
    expect(payload.error).toBe('deviceToken is required');
  });

  it('sends notifications to APNs with cleaned device tokens', async () => {
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(null, { status: 200, headers: { 'apns-id': 'apns-123' } })
    );

    const response = await app.request(
      '/relay',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          deviceToken: ' <abc 123> ',
          title: 'Hello',
          body: 'World',
          data: { category: 'chat' },
        }),
      },
      baseEnv()
    );

    expect(response.status).toBe(200);
    const payload = (await response.json()) as { apnsId?: string };
    expect(payload.apnsId).toBe('apns-123');

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0] ?? [];
    expect(url).toBe('https://api.sandbox.push.apple.com/3/device/abc123');
    const headers = init?.headers as Record<string, string>;
    expect(headers.Authorization).toMatch(/^bearer\s/i);
    expect(headers['apns-topic']).toBe('ai.aglit.mobile');
  });

  it('maps APNs error responses to HTTP status codes', async () => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ reason: 'Unregistered' }), {
        status: 410,
        headers: { 'content-type': 'application/json', 'apns-id': 'apns-err' },
      })
    );

    const response = await app.request(
      '/relay',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deviceToken: 'token', title: 'Hello', body: 'World' }),
      },
      baseEnv()
    );

    expect(response.status).toBe(410);
    const payload = (await response.json()) as { error?: string; apnsId?: string };
    expect(payload.error).toBe('Unregistered');
    expect(payload.apnsId).toBe('apns-err');
  });
});
