import { resolveRemoteChatBootstrapLoading } from './remoteChatBootstrapLoading';

describe('remote chat bootstrap loading', () => {
  const pending = {
    sessionId: 'existing-session',
    showLoginDialog: false,
    requiresTwoFactor: false,
    error: null,
    canUseEmbeddedInitialContent: false,
    hasChatShellContent: false,
    isInitializing: true,
    signingKeysRestored: false,
    isAuthenticated: false,
  };

  it('shows conversation progress during a concrete route cold load', () => {
    expect(resolveRemoteChatBootstrapLoading(pending)).toBe('conversation');
    expect(
      resolveRemoteChatBootstrapLoading({
        ...pending,
        isInitializing: false,
        signingKeysRestored: true,
        isAuthenticated: true,
      })
    ).toBe('conversation');
  });

  it('keeps new-chat startup progress until the shell is ready', () => {
    expect(resolveRemoteChatBootstrapLoading({ ...pending, sessionId: null })).toBe('new-chat');
    expect(resolveRemoteChatBootstrapLoading({ ...pending, hasChatShellContent: true })).toBeNull();
  });

  it('never replaces a retained shell or embedded history during reconnect', () => {
    expect(resolveRemoteChatBootstrapLoading({ ...pending, hasChatShellContent: true })).toBeNull();
    expect(
      resolveRemoteChatBootstrapLoading({ ...pending, canUseEmbeddedInitialContent: true })
    ).toBeNull();
  });

  it('leaves login, verification and failed reads visible', () => {
    expect(resolveRemoteChatBootstrapLoading({ ...pending, showLoginDialog: true })).toBeNull();
    expect(resolveRemoteChatBootstrapLoading({ ...pending, requiresTwoFactor: true })).toBeNull();
    expect(resolveRemoteChatBootstrapLoading({ ...pending, error: 'Forbidden' })).toBeNull();
  });

  it('does not treat a concrete session ID as authentication after bootstrap settles', () => {
    expect(
      resolveRemoteChatBootstrapLoading({
        ...pending,
        isInitializing: false,
        signingKeysRestored: true,
      })
    ).toBeNull();
  });
});
