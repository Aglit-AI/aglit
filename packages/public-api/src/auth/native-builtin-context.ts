/** Server-only context, never populated from request headers or JSON. */
export type NativeBuiltinContext = {
  provider: 'google' | 'apple';
  codeVerifier?: string;
  nonce: string;
  capture(session: {sessionId: string; csrfToken: string; user: Record<string, unknown>; expiresAt: string}): Promise<void>;
};
