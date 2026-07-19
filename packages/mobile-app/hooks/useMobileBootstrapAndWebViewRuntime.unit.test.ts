import { resolvePublicAuthInactiveSessionState } from './useMobileBootstrapAndWebViewRuntime';

describe('resolvePublicAuthInactiveSessionState', () => {
  it('preserves remote session state while requiring public login', () => {
    expect(resolvePublicAuthInactiveSessionState(true)).toEqual({
      hasSession: true,
      requiresPublicLogin: true,
    });
  });

  it('requires public login without claiming a session when remote state is unavailable', () => {
    expect(resolvePublicAuthInactiveSessionState(false)).toEqual({
      hasSession: false,
      requiresPublicLogin: true,
    });
    expect(resolvePublicAuthInactiveSessionState(undefined)).toEqual({
      hasSession: false,
      requiresPublicLogin: true,
    });
  });
});