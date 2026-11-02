export type RemoteChatBootstrapLoading = 'conversation' | 'new-chat' | null;

export function resolveRemoteChatBootstrapLoading(state: {
  sessionId: string | null;
  showLoginDialog: boolean;
  requiresTwoFactor: boolean;
  error: string | null;
  canUseEmbeddedInitialContent: boolean;
  hasChatShellContent: boolean;
  isInitializing: boolean;
  signingKeysRestored: boolean;
  isAuthenticated: boolean;
}): RemoteChatBootstrapLoading {
  if (
    state.showLoginDialog ||
    state.requiresTwoFactor ||
    state.error ||
    state.canUseEmbeddedInitialContent ||
    state.hasChatShellContent
  ) {
    return null;
  }
  if (!state.isInitializing && state.signingKeysRestored && !state.isAuthenticated) {
    return null;
  }
  return state.sessionId ? 'conversation' : 'new-chat';
}
