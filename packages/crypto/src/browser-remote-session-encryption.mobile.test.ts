import { webcrypto } from 'node:crypto';
import { getStoredEncryptionKeyPair } from './browser-remote-session-encryption';
import { deriveRemoteSessionAesKeyFromEcdh } from './remote-session-crypto';

describe('mobile vault identity in shared browser authentication', () => {
  const previousWindow = globalThis.window;
  const previousCrypto = globalThis.crypto;
  const injectedWindow = {
    addEventListener: jest.fn(),
    __AGLIT_RESTORED_ENCRYPTION_KEYS__: null as any,
  };
  beforeAll(() => {
    Object.defineProperty(globalThis, 'crypto', { configurable: true, value: webcrypto });
    Object.defineProperty(globalThis, 'window', { configurable: true, value: injectedWindow });
  });
  afterAll(() => {
    Object.defineProperty(globalThis, 'crypto', { configurable: true, value: previousCrypto });
    Object.defineProperty(globalThis, 'window', { configurable: true, value: previousWindow });
  });
  afterEach(() => jest.restoreAllMocks());
  const generate = async () => {
    const pair = await webcrypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, [
      'deriveBits',
    ]);
    const jwk = await webcrypto.subtle.exportKey('jwk', pair.privateKey);
    return {
      pair,
      privateKeyBase64: Buffer.from(jwk.d!, 'base64url').toString('base64'),
      publicKeyBase64: Buffer.from(
        await webcrypto.subtle.exportKey('spki', pair.publicKey)
      ).toString('base64'),
    };
  };
  it('registers the same key that native requests use and derives an interoperable secret', async () => {
    const client = await generate();
    const server = await generate();
    injectedWindow.__AGLIT_RESTORED_ENCRYPTION_KEYS__ = client;
    const stored = await getStoredEncryptionKeyPair();
    expect(stored?.publicKeyBase64).toBe(client.publicKeyBase64);
    expect(stored?.privateKey.extractable).toBe(false);
    const secret = await webcrypto.subtle.deriveBits(
      { name: 'ECDH', public: server.pair.publicKey },
      stored!.privateKey,
      256
    );
    const hashed = await webcrypto.subtle.digest('SHA-256', secret);
    expect(Buffer.from(hashed)).toEqual(
      Buffer.from(
        deriveRemoteSessionAesKeyFromEcdh({
          privateKeyBase64: client.privateKeyBase64,
          serverPublicKeyBase64: server.publicKeyBase64,
        })
      )
    );
  });
  it('supports the existing PKCS8 private-key representation', async () => {
    const client = await generate();
    injectedWindow.__AGLIT_RESTORED_ENCRYPTION_KEYS__ = {
      ...client,
      privateKeyBase64: Buffer.from(
        await webcrypto.subtle.exportKey('pkcs8', client.pair.privateKey)
      ).toString('base64'),
    };
    expect((await getStoredEncryptionKeyPair())?.publicKeyBase64).toBe(client.publicKeyBase64);
  });
  it('rejects incomplete vault keys instead of generating a second browser identity', async () => {
    injectedWindow.__AGLIT_RESTORED_ENCRYPTION_KEYS__ = { publicKeyBase64: 'incomplete' };
    await expect(getStoredEncryptionKeyPair()).rejects.toMatchObject({ code: 'no_encryption_key' });
  });
  it('rejects an AES-only legacy injection without registering an unrelated browser identity', async () => {
    injectedWindow.__AGLIT_RESTORED_ENCRYPTION_KEYS__ = { aesKeyBase64: 'legacy-key' };
    await expect(getStoredEncryptionKeyPair()).rejects.toMatchObject({ code: 'no_encryption_key' });
  });
  it('rejects a changed vault identity while WebCrypto is pending', async () => {
    const client = await generate();
    const next = await generate();
    injectedWindow.__AGLIT_RESTORED_ENCRYPTION_KEYS__ = client;
    const original = webcrypto.subtle.exportKey.bind(webcrypto.subtle);
    jest.spyOn(webcrypto.subtle, 'exportKey').mockImplementationOnce(async (...args: any[]) => {
      injectedWindow.__AGLIT_RESTORED_ENCRYPTION_KEYS__ = next;
      return (original as any)(...args);
    });
    await expect(getStoredEncryptionKeyPair()).rejects.toMatchObject({ code: 'no_encryption_key' });
  });
  it('rejects a public key that does not belong to the vault private key', async () => {
    const client = await generate();
    const other = await generate();
    injectedWindow.__AGLIT_RESTORED_ENCRYPTION_KEYS__ = {
      ...client,
      publicKeyBase64: other.publicKeyBase64,
    };
    await expect(getStoredEncryptionKeyPair()).rejects.toMatchObject({ code: 'no_encryption_key' });
  });
});
