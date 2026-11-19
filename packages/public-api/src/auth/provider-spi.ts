import type { OAuthProvider } from '@aglit-ai/types';
import { hasGmailSendCredentials } from '../worker/gmail-send-service';
import { BUILTIN_AUTH_IDS, deploymentPolicy, type BuiltinAuthId, type DeploymentEnv } from './deployment';
import { createOidcAuthProvider } from './providers/oidc';

export type AccountAuthIdentity = {
  provider: OAuthProvider; userEmail: string; userId: string;
  /** Set only by the verified provider adapter, never request JSON. */
  emailVerified?: boolean;
  firstName?: string; lastName?: string; accessToken?: string; refreshToken?: string;
  expiresIn?: number; scopes?: string[]; appleSignInClientId?: string; xUsername?: string;
  usedNativeGoogleLoginIdentityToken?: boolean;
  authority?: { issuer: string; subject: string };
  tokenExpiresAt?: number;
};
export type AccountAuthInput =
  | { flow: 'native'; payload: unknown }
  | { flow: 'authorization-code'; code: string; redirectUri: string; codeVerifier: string; nonce: string };
export interface AccountAuthProvider {
  readonly id: string;
  readonly displayName: string;
  readonly iconUrl?: string;
  readonly protocol: 'native' | 'oidc';
  authenticate(input: AccountAuthInput): Promise<AccountAuthIdentity | Response>;
  authorizationUrl?(input: { redirectUri: string; state: string; nonce: string; codeChallenge: string }): Promise<string>;
}
export class AuthProviderError extends Error {
  constructor(readonly code: string, readonly status: 400 | 401 | 403 | 409 | 503 = 401) { super(code); }
}
export class AccountAuthProviders {
  private providers = new Map<string, AccountAuthProvider>();
  register(provider: AccountAuthProvider): void {
    if (!/^[a-z][a-z0-9-]{0,47}$/.test(provider.id) || this.providers.has(provider.id)) throw Error('Duplicate or invalid auth provider');
    this.providers.set(provider.id, provider);
  }
  get(id: string): AccountAuthProvider {
    const provider = this.providers.get(id);
    if (!provider) throw new AuthProviderError('auth_provider_not_enabled', 403);
    return provider;
  }
  describe() {
    return [...this.providers.values()].map(({id, displayName, protocol, iconUrl}) => ({id, displayName, protocol, ...(iconUrl ? {iconUrl} : {})}));
  }
}
/** All providers enter through this SPI. Native adapters preserve the existing
 * Google/Apple/Facebook/Microsoft/X verification and protected native callbacks.
 * New providers must be compiled adapters, never modules loaded from a URL. */
export function accountAuthProviders(
  env: DeploymentEnv,
  verifyNative?: (id: BuiltinAuthId, input: AccountAuthInput) => Promise<AccountAuthIdentity | Response>,
): AccountAuthProviders {
  const policy = deploymentPolicy(env);
  const registry = new AccountAuthProviders();
  const names: Record<BuiltinAuthId, string> = { google: 'Google', apple: 'Apple', facebook: 'Facebook', microsoft: 'Microsoft', x: 'X', email: 'Email' };
  for (const id of BUILTIN_AUTH_IDS) {
    if (!policy.builtinIds.includes(id)) continue;
    if (id === 'email' && !hasGmailSendCredentials(env)) continue;
    registry.register({ id, displayName: names[id], protocol: 'native', async authenticate(input) {
      if (!verifyNative || input.flow !== 'native') throw new AuthProviderError('native_auth_flow_required', 400);
      const result = await verifyNative(id, input);
      if (!(result instanceof Response) && result.provider !== id) throw new AuthProviderError('auth_provider_mismatch');
      return result;
    } });
  }
  for (const config of policy.oidc) registry.register(createOidcAuthProvider(config, env, policy.allowLoopback));
  return registry;
}
