import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Response as NodeFetchResponse } from 'node-fetch';
import { readManagedDeviceIdentity, signedManagedDeviceRequest } from './persistent-desktop-publisher-signing';

Object.defineProperty(globalThis, 'Response', { configurable: true, value: NodeFetchResponse });

describe('persistent desktop publisher managed-device signing', () => {
  it('signs the exact method/path/body without browser authentication', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'publisher-signing-'));
    const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    fs.writeFileSync(
      path.join(root, 'app-rsa-key.pem'),
      privateKey.export({ format: 'pem', type: 'pkcs8' })
    );
    const identity = readManagedDeviceIdentity(root, 'device-1');
    let observed: { headers: Headers; body: string; method: string; url: string } | null = null;
    try {
      await signedManagedDeviceRequest({
        baseUrl: 'https://app.aglit.ai',
        body: { agentId: 'agent-1', participantRole: 'publisher' },
        deviceId: identity.deviceId,
        method: 'POST',
        path: '/publisher/path',
        privateKey: identity.privateKey,
        fetchImpl: async (input, init) => {
          observed = {
            headers: new Headers(init?.headers),
            body: String(init?.body),
            method: String(init?.method),
            url: String(input),
          };
          return new Response(JSON.stringify({ sessionId: 'publisher-session' }), {
            status: 201,
            headers: { 'content-type': 'application/json' },
          });
        },
      });
      expect(observed).not.toBeNull();
      const request = observed!;
      expect(request.headers.get('cookie')).toBeNull();
      expect(request.headers.get('authorization')).toBeNull();
      expect(request.headers.get('x-aglit-device-id')).toBe('device-1');
      const canonical = [
        `method=${request.method}`,
        'path=/publisher/path',
        `timestamp=${request.headers.get('x-aglit-request-timestamp')}`,
        `nonce=${request.headers.get('x-aglit-request-nonce')}`,
        'deviceId=device-1',
        `bodySha256=${crypto.createHash('sha256').update(request.body).digest('hex')}`,
      ].join('\n');
      const encoded = request.headers.get('x-aglit-request-signature')!.replace(/-/g, '+').replace(/_/g, '/');
      expect(
        crypto.verify('RSA-SHA256', Buffer.from(canonical), publicKey, Buffer.from(encoded, 'base64'))
      ).toBe(true);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
