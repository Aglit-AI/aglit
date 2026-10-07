import {
  mergeMobileWebSessionMaterial,
  readMobileWebSessionSnapshot,
} from './mobileWebSessionSync';

describe('WebView remote session synchronization', () => {
  const old = {
    sessionId: 'old',
    sessionToken: 'old-token',
    serverPublicKey: 'old-key',
  };
  it('updates the native voice snapshot after web recovery without changing other devices', () => {
    const other = { ...old, sessionId: 'other' };
    const sessions = { phone: old, other };
    const result = mergeMobileWebSessionMaterial(sessions, 'phone', 'phone', {
      sessionId: 'new',
      sessionToken: 'new-token',
      serverPublicKey: 'new-key',
    });
    expect(result?.phone).toEqual({
      sessionId: 'new',
      sessionToken: 'new-token',
      serverPublicKey: 'new-key',
    });
    expect(result?.other).toBe(other);
    expect(sessions.phone).toBe(old);
  });
  it('rejects a stale document after the native device selection changes', () => {
    expect(mergeMobileWebSessionMaterial({ phone: old }, 'phone', 'other', old)).toBeNull();
  });
  it('does not persist incomplete or missing device material', () => {
    expect(
      mergeMobileWebSessionMaterial({}, 'phone', 'phone', {
        ...old,
        sessionToken: '',
      })
    ).toBeNull();
    expect(mergeMobileWebSessionMaterial({ phone: old }, null, 'phone', old)).toBeNull();
  });
  it('preserves stable records and replaces complete snapshots', () => {
    expect(mergeMobileWebSessionMaterial({ phone: old }, 'phone', 'phone', old)).toBeNull();
    expect(
      mergeMobileWebSessionMaterial({ phone: old }, 'phone', 'phone', {
        ...old,
        serverPublicKey: 'new-key',
      })?.phone
    ).toEqual({ ...old, serverPublicKey: 'new-key' });
  });
  const scope = {
    scopeId: 'document-1',
    deviceId: 'phone',
    accountId: 'review@example.test',
    clientEncryptionPublicKey: 'vault-key',
  };
  const snapshot = {
    ...old,
    ...scope,
    version: 1,
    authenticatedEmail: scope.accountId,
  };
  it('accepts a complete authenticated snapshot bound to the native vault and account', () => {
    expect(readMobileWebSessionSnapshot(snapshot, scope)).toEqual(snapshot);
  });
  it.each([
    { deviceId: 'other' },
    { scopeId: 'old-document' },
    { authenticatedEmail: 'other@example.test' },
    { clientEncryptionPublicKey: 'browser-key' },
    { sessionToken: '' },
    { serverPublicKey: '' },
    { version: 2 },
  ])('rejects stale, foreign or incomplete material %p', mutation => {
    expect(readMobileWebSessionSnapshot({ ...snapshot, ...mutation }, scope)).toBeNull();
  });
  it('rejects material after logout', () => {
    expect(readMobileWebSessionSnapshot(snapshot, { ...scope, accountId: null })).toBeNull();
  });
});
