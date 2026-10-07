import { createPublicApiSecurityManager } from '../../public-api-client/src/browser-remote-session-manager';
import * as encryption from '../../public-api-client/src/browser-remote-session-client';

jest.mock('../../public-api-client/src/browser-remote-session-client', () => ({
  configureRemoteSessionEncryptionRuntimeContext: jest.fn(),
  waitForRemoteSessionCredentialUpdate: jest.fn().mockResolvedValue(undefined),
  runRemoteSessionCredentialUpdate: (commit: () => Promise<unknown>) => commit(),
  getStoredEncryptionKeyPair: jest
    .fn()
    .mockResolvedValue({ privateKey: {}, publicKeyBase64: 'vault-public' }),
  generateEncryptionKeyPair: jest.fn(),
  storeEncryptionKeyPair: jest.fn().mockResolvedValue(undefined),
  setServerEncryptionPublicKey: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('@aglit-ai/crypto/request-signing', () => ({
  configureRequestSigningRuntimeContext: jest.fn(),
  getSigningKeyInfo: jest.fn(),
}));

describe('shared mobile authentication commit', () => {
  const payload = {
    authenticated: true,
    authenticatedEmail: 'review@example.test',
    sessionId: 'new-session',
    sessionToken: 'new-token',
    serverEncryptionPublicKey: 'server-key',
  };
  const create = (onCommit: jest.Mock) =>
    createPublicApiSecurityManager({
      setRemoteSessionToken: jest.fn(),
      setRemoteSessionId: jest.fn(),
      setRemoteUserEmail: jest.fn(),
      setPublicChatAuthSessionId: jest.fn(),
      setPublicChatSessionOwnerToken: jest.fn(),
      clearRemoteSessionToken: jest.fn(),
      clearRemoteSessionId: jest.fn(),
      clearPublicChatAuthSessionId: jest.fn(),
      onAuthenticatedBootstrapCommitted: onCommit,
    });
  beforeEach(() => jest.clearAllMocks());
  it('publishes one complete snapshot after the vault identity and server key commit', async () => {
    const onCommit = jest.fn();
    const request = jest.fn().mockResolvedValue(payload);
    const manager = create(onCommit);
    const result = await manager.authenticateAndCommitBootstrap({
      clientInstanceId: 'mobile-client',
      logPrefix: '[test]',
      externalSigningPublicKey: 'vault-signing',
      externalSigningKeyAlgorithm: 'Ed25519',
      request,
    });
    expect(result?.bootstrap.sessionId).toBe('new-session');
    expect(request.mock.calls[0][0].encryptionPublicKey).toBe('vault-public');
    expect(encryption.generateEncryptionKeyPair).not.toHaveBeenCalled();
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit.mock.calls[0][0]).toMatchObject({
      sessionToken: 'new-token',
      sessionId: 'new-session',
      authenticatedEmail: 'review@example.test',
      serverEncryptionPublicKey: 'server-key',
    });
    expect(onCommit.mock.invocationCallOrder[0]).toBeGreaterThan(
      (encryption.setServerEncryptionPublicKey as jest.Mock).mock.invocationCallOrder[0]
    );
  });
  it('coalesces simultaneous requests for the same identity', async () => {
    let finish!: (value: typeof payload) => void;
    const request = jest.fn(
      () =>
        new Promise<typeof payload>(resolve => {
          finish = resolve;
        })
    );
    const onCommit = jest.fn();
    const manager = create(onCommit);
    const options = {
      clientInstanceId: 'client',
      logPrefix: '[test]',
      externalSigningPublicKey: 'vault-signing',
      request,
    };
    const first = manager.authenticateAndCommitBootstrap(options);
    const second = manager.authenticateAndCommitBootstrap(options);
    for (let index = 0; index < 10 && !finish; index++) await Promise.resolve();
    finish(payload);
    await Promise.all([first, second]);
    expect(request).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledTimes(1);
  });
  it('never publishes a response from a replaced account/document scope', async () => {
    let finish!: (value: typeof payload) => void;
    let scope = 'old-account-document';
    const onCommit = jest.fn();
    const manager = create(onCommit);
    manager.configureRuntimeSecurity({
      getEncryptionStorageKey: () => 'device',
      getAuthenticationScopeKey: () => scope,
    });
    const result = manager.authenticateAndCommitBootstrap({
      clientInstanceId: 'client',
      logPrefix: '[test]',
      externalSigningPublicKey: 'vault-signing',
      request: () =>
        new Promise<typeof payload>(resolve => {
          finish = resolve;
        }),
    });
    for (let index = 0; index < 10 && !finish; index++) await Promise.resolve();
    scope = 'new-account-document';
    finish(payload);
    expect(await result).toBeNull();
    expect(onCommit).not.toHaveBeenCalled();
  });
});
