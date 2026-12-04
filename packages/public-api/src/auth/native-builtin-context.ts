export type NativeGoogleFailure =
  | 'google_exchange_input' | 'google_token_endpoint' | 'google_access_token_missing'
  | 'google_id_token_missing' | 'google_exchange_runtime' | 'google_jwt_input'
  | 'google_jwt_signature' | 'google_jwt_expired' | 'google_jwt_claims'
  | 'google_jwks_unavailable' | 'google_jwt_runtime' | 'google_jwt_type'
  | 'google_jwt_unsupported' | 'google_identity_claims'
  | 'google_jwt_type_key' | 'google_jwt_type_algorithm' | 'google_jwt_type_signal'
  | 'google_jwt_type_fetch' | 'google_jwt_type_crypto';

/** Server-only context, never populated from request headers or JSON. */
export type NativeBuiltinContext = {
  persistentSession?: boolean;
  browserSession?: boolean;
  computerId?: string;
  provider: 'google' | 'apple';
  codeVerifier?: string;
  nonce: string;
  reportGoogleFailure?(failure: NativeGoogleFailure): void;
  capture(session: {sessionId: string; csrfToken: string; user: Record<string, unknown>; expiresAt: string}): Promise<void>;
};
