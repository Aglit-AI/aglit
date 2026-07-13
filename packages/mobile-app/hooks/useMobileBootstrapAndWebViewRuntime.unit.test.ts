import { resolvePublicAuthInactiveSessionState } from './useMobileBootstrapAndWebViewRuntime';

describe('resolvePublicAuthInactiveSessionState', () => {
  it('keeps the authenticated chat surface mounted when remote state is recoverable', () => {
    expect(resolvePublicAuthInactiveSessionState(true)).toBe(true);
  });

  it('shows login when no recoverable session state exists', () => {
    expect(resolvePublicAuthInactiveSessionState(false)).toBe(false);
    expect(resolvePublicAuthInactiveSessionState(undefined)).toBe(false);
  });
});